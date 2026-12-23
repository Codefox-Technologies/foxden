import { and, asc, eq, gte, inArray, ne, sql } from "drizzle-orm";
import type { User } from "@/lib/auth/session";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { socialAccountDays, socialAccounts } from "@/lib/db/schema";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { accountRow, checkAccount, getAccount, type AccountRow } from "./accounts";
import { isSocialError, redact } from "./errors";
import { NETWORKS } from "./networks";
import { routeAudience } from "./routes";
import { X_NOT_READ } from "./routes/outstand";
import { PAGES_ONLY_AUDIENCE } from "./routes/upload-post";
import { serviceOfAccount } from "./services";
import { HEAD } from "@/lib/brand/head";

/**
 * One dated row a UTC day; a day already read costs no call. A failed read keeps a row with the reason and no
 * figures, and never replaces a count; a day never read has no row. Both are gaps, never a zero. Counts from two
 * networks are never added.
 */

const HOUR = 3_600_000;
/** Four times a day, so a failed read is tried again before the day ends. */
export const AUDIENCE_LOOK_MS = 6 * HOUR;
export const AUDIENCE_DAYS = 90;
/** In days. */
const STAND_IN_DAYS = 3;

export const dayOf = (at: Date): string => at.toISOString().slice(0, 10);
const addDays = (day: string, n: number): string => dayOf(new Date(Date.parse(`${day}T00:00:00Z`) + n * 24 * HOUR));

export async function enqueueAudienceOnBoot(dbx: DbOrTx = getDb()): Promise<void> {
  await enqueueChainOnBoot(dbx, "social.read_audience", `social.read_audience:boot:${dayOf(new Date())}`);
}

const labelOf = (a: Pick<AccountRow, "network" | "config">): string => (a.network === "other" && typeof a.config.networkName === "string" ? a.config.networkName : NETWORKS[a.network].label);

/** Null when they are read. The job makes no call for one that is not. */
export function notReadWhy(a: Pick<AccountRow, "route" | "network" | "kind" | "config">): string | null {
  if (a.route === "manual") return `Posted by hand: ${HEAD.name} has no connection to this account, so its followers are not read.`;
  // The practice network answers as the real one would.
  if ((a.route === "direct" || a.route === "fake") && a.network === "linkedin" && a.kind === "profile") return `LinkedIn gives a member's follower count only with a permission ${HEAD.name} does not ask for. A company page's followers are read.`;
  if (a.route === "service") {
    const service = serviceOfAccount(a);
    const page = typeof a.config.pageId === "string" && a.config.pageId !== "personal";
    if (service === "outstand" && a.network === "x") return X_NOT_READ;
    if (service === "upload_post" && (a.network === "facebook" || a.network === "linkedin") && !page) return PAGES_ONLY_AUDIENCE;
  }
  return null;
}

type Reading = { followers: number | null; following: number | null; posts: number | null; note: string | null };

/** Unless that day already has a count; never for an account disconnected meanwhile. */
async function keep(db: Db, accountId: string, day: string, r: Reading, now: Date): Promise<boolean> {
  const rows = await db.execute(sql`
    INSERT INTO social_account_days (account_id, day, followers, following, posts, note, read_at)
    SELECT ${accountId}, ${day}::date, ${r.followers}, ${r.following}, ${r.posts}, ${r.note}, ${now.toISOString()}::timestamptz
    WHERE EXISTS (SELECT 1 FROM social_accounts WHERE id = ${accountId} AND state <> 'disconnected')
    ON CONFLICT (account_id, day) DO UPDATE SET followers = excluded.followers, following = excluded.following, posts = excluded.posts, note = excluded.note, read_at = excluded.read_at
    WHERE social_account_days.followers IS NULL
    RETURNING account_id`);
  return (rows as unknown as unknown[]).length > 0;
}

export type AudienceRead = "read" | "already" | "no_count" | "failed" | "not_read" | "gone";

export async function readAudience(db: Db, accountId: string, now: Date = new Date()): Promise<AudienceRead> {
  const account = await accountRow(db, accountId);
  if (!account || account.state === "disconnected") return "gone";
  if (notReadWhy(account)) return "not_read";
  const day = dayOf(now);
  const [had] = await db.select({ followers: socialAccountDays.followers }).from(socialAccountDays).where(and(eq(socialAccountDays.accountId, accountId), eq(socialAccountDays.day, day))).limit(1);
  if (had?.followers != null) return "already";
  try {
    const got = await routeAudience(db, account, now);
    if (got.followers === null) {
      await keep(db, accountId, day, { followers: null, following: null, posts: null, note: `${labelOf(account)} did not give a follower count for this account.` }, now);
      return "no_count";
    }
    const kept = await keep(db, accountId, day, { followers: got.followers, following: got.following ?? null, posts: got.posts ?? null, note: null }, now);
    return kept ? "read" : "gone";
  } catch (err) {
    if (!isSocialError(err)) throw err;
    await keep(db, accountId, day, { followers: null, following: null, posts: null, note: redact(err.detail).slice(0, 500) }, now);
    // A failed read never demotes an account: a refused sign-in is a question for the account's own check.
    if (err.kind === "auth") await checkAccount(db, account.id, {}, now).catch(() => {});
    return "failed";
  }
}

export async function runReadAudience(db: Db, jobId: string, now: Date = new Date()): Promise<Record<AudienceRead, number>> {
  await enqueueNextRun(db, "social.read_audience", jobId, new Date(now.getTime() + AUDIENCE_LOOK_MS));
  const done: Record<AudienceRead, number> = { read: 0, already: 0, no_count: 0, failed: 0, not_read: 0, gone: 0 };
  const day = dayOf(now);
  const counted = db.select({ id: socialAccountDays.accountId }).from(socialAccountDays).where(and(eq(socialAccountDays.day, day), sql`${socialAccountDays.followers} IS NOT NULL`));
  const live = await db
    .select({ id: socialAccounts.id })
    .from(socialAccounts)
    .where(and(eq(socialAccounts.state, "connected"), ne(socialAccounts.route, "manual"), sql`${socialAccounts.id} NOT IN (${counted})`))
    .orderBy(asc(socialAccounts.id));
  for (const a of live) {
    try {
      done[await readAudience(db, a.id, now)]++;
    } catch (err) {
      console.error(`social.read_audience: ${a.id}: ${err instanceof Error ? err.message : String(err)}`);
      done.failed++;
    }
  }
  return done;
}

export interface AudienceDay {
  day: string;
  followers: number | null;
  /** Null for a day never read. */
  note: string | null;
}

export interface AudienceChange {
  days: 7 | 30 | 90;
  /** Null when no reading stands for then. */
  by: number | null;
  since: string | null;
}

export interface AudienceView {
  accountId: string;
  networkLabel: string;
  /** Why this account's followers are never read; null when they are. */
  notRead: string | null;
  latest: { day: string; followers: number; following: number | null; posts: number | null; readAt: Date } | null;
  changes: AudienceChange[];
  /** Oldest first, today last: a day without a count is a gap. */
  days: AudienceDay[];
  /** From the first day a read was made. */
  missed: number;
  lastNote: { day: string; note: string } | null;
}

/** On that day, or the nearest within three days before it. */
function readingFor(days: AudienceDay[], day: string): AudienceDay | null {
  for (let back = 0; back <= STAND_IN_DAYS; back++) {
    const want = addDays(day, -back);
    const hit = days.find((d) => d.day === want && d.followers !== null);
    if (hit) return hit;
  }
  return null;
}

export function audienceOf(rows: ReadonlyArray<{ day: string; followers: number | null; following: number | null; posts: number | null; note: string | null; readAt: Date }>, today: string): Omit<AudienceView, "accountId" | "networkLabel" | "notRead"> {
  const from = addDays(today, -AUDIENCE_DAYS);
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const days: AudienceDay[] = [];
  for (let d = from; d <= today; d = addDays(d, 1)) {
    const r = byDay.get(d);
    days.push({ day: d, followers: r?.followers ?? null, note: r && r.followers === null ? r.note : null });
  }
  const counted = rows.filter((r) => r.followers !== null && r.day >= from && r.day <= today).sort((a, b) => b.day.localeCompare(a.day));
  const top = counted[0];
  const latest = top ? { day: top.day, followers: top.followers!, following: top.following, posts: top.posts, readAt: top.readAt } : null;
  const changes = ([7, 30, 90] as const).map((n): AudienceChange => {
    const then = latest ? readingFor(days, addDays(latest.day, -n)) : null;
    return { days: n, by: latest && then ? latest.followers - then.followers! : null, since: then?.day ?? null };
  });
  const firstRead = rows.map((r) => r.day).filter((d) => d >= from && d <= today).sort()[0];
  const newest = [...rows].filter((r) => r.day <= today).sort((a, b) => b.day.localeCompare(a.day))[0];
  return {
    latest,
    changes,
    days,
    missed: firstRead ? days.filter((d) => d.day >= firstRead && d.followers === null).length : 0,
    lastNote: newest && newest.followers === null && newest.note && (!latest || newest.day > latest.day) ? { day: newest.day, note: newest.note } : null,
  };
}

export async function accountAudience(db: Db, viewer: User, accountId: string, now: Date = new Date()): Promise<AudienceView | null> {
  const view = await getAccount(db, viewer, accountId);
  if (!view) return null;
  const row = await accountRow(db, accountId);
  if (!row) return null;
  const today = dayOf(now);
  const rows = await db
    .select({ day: socialAccountDays.day, followers: socialAccountDays.followers, following: socialAccountDays.following, posts: socialAccountDays.posts, note: socialAccountDays.note, readAt: socialAccountDays.readAt })
    .from(socialAccountDays)
    .where(and(eq(socialAccountDays.accountId, accountId), gte(socialAccountDays.day, addDays(today, -AUDIENCE_DAYS))))
    .orderBy(asc(socialAccountDays.day));
  return { accountId, networkLabel: view.networkLabel, notRead: notReadWhy(row), ...audienceOf(rows, today) };
}

export async function latestFollowers(db: Db, accountIds: readonly string[]): Promise<Map<string, { day: string; followers: number }>> {
  if (!accountIds.length) return new Map();
  const rows = await db
    .selectDistinctOn([socialAccountDays.accountId], { accountId: socialAccountDays.accountId, day: socialAccountDays.day, followers: socialAccountDays.followers })
    .from(socialAccountDays)
    .where(and(inArray(socialAccountDays.accountId, [...accountIds]), sql`${socialAccountDays.followers} IS NOT NULL`))
    .orderBy(socialAccountDays.accountId, sql`${socialAccountDays.day} DESC`);
  return new Map(rows.map((r) => [r.accountId, { day: r.day, followers: r.followers! }]));
}
