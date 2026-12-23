import { and, asc, eq, isNull, lte, ne, or, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage, MANAGE_REFUSAL } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { listeningAccounts, mentions, socialAccounts, type OwnReadingState } from "@/lib/db/schema";
import { enqueueJob } from "@/lib/jobs/service";
import { accountRow, markBroken, reasonOf, type AccountRow } from "@/lib/social/accounts";
import { isSocialError, SocialError } from "@/lib/social/errors";
import { withSendDeadline } from "@/lib/social/http";
import { postingServiceStatus } from "@/lib/social/service-accounts";
import { Unreadable } from "@/lib/social/routes";
import { storeHeard } from "../intake";
import { getListeningSettings } from "../settings";
import { blueskyReader } from "./bluesky";
import { facebookReader } from "./facebook";
import { fakeReader } from "./fake";
import { instagramReader } from "./instagram";
import { linkedinReader } from "./linkedin";
import { mastodonReader } from "./mastodon";
import { NeedsPermission, type OwnReading } from "./reading";
import { needsXOptIn, serviceCapabilities, serviceReader } from "./service";
import type { ReadableState } from "./types";
import { OWN_REFUSE, OWN_WORDS } from "./words";
import { keepingDays } from "../words";

/** Only accounts of the company (`owner_id` null, connected) are ever read: a person's own accounts never are. */

/** In minutes. LinkedIn's Development tier allows 500 calls a day for the app. */
export const OWN_EVERY_MINUTES: Readonly<Record<string, number>> = { bluesky: 5, mastodon: 5, linkedin: 30, facebook: 5, instagram: 10, service: 10, fake: 1 };
/** What it read is kept, and the rest carries on next time. */
const READ_DEADLINE_MS = 60_000;
const MINUTE_MS = 60_000;

const DIRECT: Readonly<Record<string, OwnReading>> = { bluesky: blueskyReader, mastodon: mastodonReader, linkedin: linkedinReader, facebook: facebookReader, instagram: instagramReader };

export function readerFor(account: Pick<AccountRow, "route" | "network"> & { config?: Record<string, unknown> }): OwnReading | null {
  if (account.route === "fake") return fakeReader;
  // An account posted to only by hand holds no sign-in: nothing reads it.
  if (account.route === "manual") return null;
  if (account.route === "service") return account.config?.practice === true ? fakeReader : serviceReader;
  return DIRECT[account.network] ?? null;
}

const everyFor = (account: Pick<AccountRow, "route" | "network">) => OWN_EVERY_MINUTES[account.route === "direct" ? account.network : account.route] ?? 10;

export function readable(account: AccountRow): ReadableState {
  const reader = readerFor(account);
  if (!reader) return { state: "cannot_read", words: OWN_WORDS.notRead };
  return reader.readable(account);
}

/** Check once per list, including accounts left behind after switching posting services. */
async function channelPermission(db: DbOrTx, accounts: AccountRow[], now = new Date()) {
  const hasService = accounts.some((a) => a.route === "service" && !a.config.practice);
  const service = hasService ? await postingServiceStatus(db) : null;
  return (a: AccountRow): ReadableState => {
    const can = readable(a);
    if (can !== "ok") return can;
    if (a.tokenExpiresAt && a.tokenExpiresAt <= now) return { state: "cannot_read", words: OWN_WORDS.broken };
    if (a.route === "service" && !a.config.practice && !service?.supports(a)) {
      return { state: "cannot_read", words: "Check the posting key in Settings, Connections and reconnect the account." };
    }
    return "ok";
  };
}

const companyLive = and(isNull(socialAccounts.ownerId), eq(socialAccounts.state, "connected"));

/** On, except for X. One that was switched off stays as it is. */
export async function syncOwnAccounts(dbx: DbOrTx, now: Date = new Date()): Promise<number> {
  const missing = await dbx
    .select({ id: socialAccounts.id, route: socialAccounts.route, network: socialAccounts.network, config: socialAccounts.config })
    .from(socialAccounts)
    .leftJoin(listeningAccounts, eq(listeningAccounts.accountId, socialAccounts.id))
    .where(and(companyLive, isNull(listeningAccounts.accountId)));
  if (!missing.length) return 0;
  const made = await dbx
    .insert(listeningAccounts)
    .values(missing.map((a) => ({ accountId: a.id, isOn: !needsXOptIn(a), everyMinutes: everyFor(a), nextReadAt: now })))
    .onConflictDoNothing()
    .returning({ id: listeningAccounts.accountId });
  return made.length;
}

export async function queueDueOwn(db: Db, now: Date, minute: string): Promise<number> {
  await syncOwnAccounts(db, now);
  const due = await db
    .select({ id: listeningAccounts.accountId })
    .from(listeningAccounts)
    .innerJoin(socialAccounts, eq(socialAccounts.id, listeningAccounts.accountId))
    .where(and(eq(listeningAccounts.isOn, true), companyLive,
      or(ne(socialAccounts.route, "service"), ne(socialAccounts.network, "x"), sql`${socialAccounts.config} @> '{"practice":true}'`, sql`${listeningAccounts.cursor} @> '{"xOptIn":true}'`),
      or(isNull(listeningAccounts.nextReadAt), lte(listeningAccounts.nextReadAt, now))))
    .orderBy(asc(listeningAccounts.nextReadAt));
  for (const a of due) await enqueueJob(db, "listening.own", { accountId: a.id }, { idempotencyKey: `listening.own:${a.id}:${minute}` });
  return due.length;
}

export interface OwnReadResult {
  stored: number;
  state: OwnReadingState;
}

/**
 * A refusal that means the grant is dead marks the social account broken exactly as a publish would; a missing
 * permission leaves publishing alone; a source that asked to slow down is next read when it said.
 */
export async function runOwnRead(db: Db, accountId: string, now: Date = new Date()): Promise<OwnReadResult | null> {
  const account = await accountRow(db, accountId);
  if (!account || account.ownerId !== null || account.state !== "connected") return null;
  // The row's next time moves on first, so a slow read is never joined by a second.
  const [row] = await db
    .update(listeningAccounts)
    .set({ nextReadAt: sql`${now.toISOString()}::timestamptz + make_interval(mins => ${listeningAccounts.everyMinutes})` })
    .where(and(eq(listeningAccounts.accountId, accountId), eq(listeningAccounts.isOn, true), or(isNull(listeningAccounts.nextReadAt), lte(listeningAccounts.nextReadAt, now))))
    .returning();
  if (!row || (needsXOptIn(account) && row.cursor.xOptIn !== true)) return null;
  const next = new Date(now.getTime() + row.everyMinutes * MINUTE_MS);
  // A manager may have opted out while the requests were in flight. Never restore stale X consent.
  const keep = (set: Partial<typeof listeningAccounts.$inferInsert>) => db.update(listeningAccounts).set({ nextReadAt: next, ...set })
    .where(and(eq(listeningAccounts.accountId, accountId), eq(listeningAccounts.isOn, true), eq(listeningAccounts.cursor, row.cursor)));
  const reader = readerFor(account);
  const can = (await channelPermission(db, [account], now))(account);
  if (!reader || can !== "ok") {
    const said = can === "ok" ? { state: "cannot_read" as const, words: OWN_WORDS.notRead } : can;
    await keep({ state: said.state, stateDetail: said.words });
    return { stored: 0, state: said.state };
  }
  try {
    const { heard, cursor, warning, retryAfter } = await withSendDeadline(Date.now() + READ_DEADLINE_MS, () => reader.read(db, account, row.cursor));
    const kept = await storeHeard(db, "own", heard, now);
    const intake = kept.stopped ? "Daily listening limit reached. Unstored items will be read again."
      : kept.skipped.failed ? "Some items could not be stored. They will be read again." : null;
    const state = warning || intake ? "failing" : "ok";
    await keep({ ...(intake ? {} : { cursor, lastReadAt: now }), state, stateDetail: intake ?? warning ?? null, ...(retryAfter && retryAfter > next ? { nextReadAt: retryAfter } : {}) });
    return { stored: kept.stored.length, state };
  } catch (err) {
    if (err instanceof NeedsPermission) {
      await keep({ state: "needs_permission", stateDetail: err.words });
      return { stored: 0, state: "needs_permission" };
    }
    if (!isSocialError(err)) throw err;
    // A refusal for reading is not a refusal to publish: the account goes on working.
    if (err.kind === "forbidden") {
      await keep({ state: "needs_permission", stateDetail: OWN_WORDS.needsPermission });
      return { stored: 0, state: "needs_permission" };
    }
    // A dead grant, or an account gone at its network, marks it broken exactly as a publish would.
    const reason = err instanceof Unreadable ? "unreadable" : err.kind === "auth" || err.kind === "not_found" ? reasonOf(err) : null;
    if (reason && account.route !== "service") await markBroken(db, account, reason, err.detail, now);
    await keep({ state: "failing", stateDetail: err.detail, ...(err.kind === "rate_limited" && err.retryAfter ? { nextReadAt: err.retryAfter } : {}) });
    return { stored: 0, state: "failing" };
  }
}

export interface OwnChannel {
  accountId: string;
  capabilities?: readonly string[];
  network: string;
  route: string;
  handle: string;
  displayName: string;
  on: boolean;
  state: OwnReadingState | "reading" | "off" | "broken";
  words: string;
  everyMinutes: number;
  lastReadAt: Date | null;
}

/** People's own accounts are not listed: they are never read. */
export async function ownChannels(dbx: DbOrTx): Promise<OwnChannel[]> {
  const rows = await dbx
    .select({ a: socialAccounts, l: listeningAccounts })
    .from(socialAccounts)
    .leftJoin(listeningAccounts, eq(listeningAccounts.accountId, socialAccounts.id))
    .where(and(isNull(socialAccounts.ownerId), ne(socialAccounts.state, "disconnected")))
    .orderBy(asc(socialAccounts.network), asc(socialAccounts.connectedAt));
  const permission = await channelPermission(dbx, rows.map(({ a }) => a));
  return rows.map(({ a, l }) => {
    const on = (l?.isOn ?? true) && (!needsXOptIn(a) || l?.cursor.xOptIn === true);
    const can = permission(a);
    const base = { ...(a.route === "service" ? { capabilities: serviceCapabilities(a) } : {}), accountId: a.id, network: a.network, route: a.route, handle: a.handle, displayName: a.displayName, on, everyMinutes: l?.everyMinutes ?? everyFor(a), lastReadAt: l?.lastReadAt ?? null };
    if (a.state === "broken") return { ...base, state: "broken" as const, words: OWN_WORDS.broken };
    if (can !== "ok") return { ...base, state: can.state, words: can.words };
    if (!on) return { ...base, state: "off" as const, words: OWN_WORDS.readingOff };
    if (l && l.state !== "ok") return { ...base, state: l.state, words: l.stateDetail ?? OWN_WORDS.needsPermission };
    return { ...base, state: "reading" as const, words: a.route === "service" ? "Reading the company inbox" : OWN_WORDS.reading };
  });
}

/** The one line a company account's row on Social accounts draws when reading it needs something; null when nothing. */
export async function readingLines(dbx: DbOrTx): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const c of await ownChannels(dbx)) {
    if (c.state === "needs_permission") out[c.accountId] = c.words === OWN_WORDS.needsPermission ? OWN_WORDS.needsPermissionRow : c.words;
    else if (c.state === "cannot_read") out[c.accountId] = c.words;
  }
  return out;
}

/** The account goes on publishing. A read that works afterwards says the line's own state again. */
export async function answeringNeedsPermission(dbx: DbOrTx, account: Pick<AccountRow, "id" | "route" | "network">): Promise<string> {
  const words = account.route === "direct" && (account.network === "facebook" || account.network === "instagram") ? OWN_WORDS.metaPermissions : OWN_WORDS.answerPermission;
  await dbx
    .insert(listeningAccounts)
    .values({ accountId: account.id, everyMinutes: everyFor(account), state: "needs_permission", stateDetail: words })
    .onConflictDoUpdate({ target: listeningAccounts.accountId, set: { state: "needs_permission", stateDetail: words } });
  return words;
}

/** A manager's, never an agent's. Its heard items stay. */
export async function setOwnChannelReading(db: Db, by: User, accountId: string, on: unknown, now: Date = new Date()): Promise<Refused | { on: boolean; changed: boolean }> {
  if (by.kind === "agent" || !canManage(by)) return { error: MANAGE_REFUSAL };
  if (typeof on !== "boolean") return { error: OWN_REFUSE.on };
  const account = await accountRow(db, accountId);
  if (!account || account.state === "disconnected") return { error: OWN_REFUSE.notFound };
  if (account.ownerId !== null) return { error: OWN_REFUSE.notCompany };
  if (on) {
    if (account.state !== "connected") return { error: OWN_WORDS.broken };
    const permission = (await channelPermission(db, [account], now))(account);
    if (permission !== "ok") return { error: permission.words };
  }
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(listeningAccounts).where(eq(listeningAccounts.accountId, accountId)).for("update").limit(1);
    if (row && row.isOn === on && (!needsXOptIn(account) || !on || row.cursor.xOptIn === true)) return { on, changed: false };
    const consent = needsXOptIn(account) ? { cursor: { ...row?.cursor, xOptIn: on } } : {};
    if (row) await tx.update(listeningAccounts).set({ isOn: on, ...consent, ...(on ? { nextReadAt: now } : {}) }).where(eq(listeningAccounts.accountId, accountId));
    else await tx.insert(listeningAccounts).values({ accountId, isOn: on, ...consent, everyMinutes: everyFor(account), nextReadAt: now });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "listening.own_reading", targetType: "social_account", targetId: accountId, meta: { network: account.network, on } });
    return { on, changed: true };
  });
}

/** Its words, name and counts are kept again from now for as long as the network allows. */
export async function readItemAgain(db: Db, _by: User, mentionId: string, now: Date = new Date()): Promise<Refused | { words: boolean; wordsUntil: Date }> {
  const [m] = await db.select().from(mentions).where(eq(mentions.id, mentionId)).limit(1);
  if (!m) return { error: "That item does not exist." };
  if (m.source !== "own" || !m.accountId) return { error: OWN_REFUSE.againNotOwn };
  const account = await accountRow(db, m.accountId);
  if (!account || account.ownerId !== null || account.state !== "connected") return { error: OWN_REFUSE.notFound };
  const reader = readerFor(account);
  if (!reader?.again) return { error: OWN_REFUSE.againNot };
  let fresh;
  try {
    fresh = await withSendDeadline(Date.now() + READ_DEADLINE_MS, () => reader.again!(db, account, m.remoteId));
  } catch (err) {
    if (err instanceof SocialError) return { error: err.detail };
    throw err;
  }
  if (!fresh) return { error: OWN_REFUSE.againGone };
  const settings = await getListeningSettings(db);
  const kept = keepingDays(settings.keepDays) * 86_400_000;
  const wordsUntil = new Date(now.getTime() + Math.min(fresh.keepHours ? fresh.keepHours * 3_600_000 : kept, kept));
  await db
    .update(mentions)
    .set({
      words: fresh.words ? fresh.words.slice(0, 5_000) : null,
      authorName: fresh.author?.name ?? null,
      authorHandle: fresh.author?.handle ?? null,
      authorUrl: fresh.author?.url ?? null,
      reach: fresh.reach ?? m.reach,
      wordsUntil,
      nameUntil: fresh.nameHours ? new Date(now.getTime() + fresh.nameHours * 3_600_000) : null,
      deletedAtSource: null,
    })
    .where(eq(mentions.id, mentionId));
  return { words: !!fresh.words, wordsUntil };
}
