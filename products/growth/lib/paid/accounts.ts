import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { adAccounts, adConnections, users, type AdAccountPlatform, type AdAccountUse } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { openCredentials, sealCredentials } from "./box";
import { connectRefusal, dropGrant, openGrant } from "./connect";
import { adapterFor } from "./platforms";
import { LIMITS, PLATFORM_ORDER } from "./platforms/limits";
import { isAdPlatformError, type Account, type Conn } from "./platforms/types";
import { ZERNIO_NAME, ZERNIO_WORDS } from "./platforms/zernio";
import { costsFromSpend } from "./spend-costs";
import { ACCOUNT_REFUSE, ACCOUNT_STATE_WORDS, BROKEN_WORDS } from "./words";

/**
 * A token is sealed per connection and never answered by a tool, written to the activity log or carried in a job's
 * payload.
 */

export const USES: readonly AdAccountUse[] = ["audiences", "conversions", "spend"];
const DAY_MS = 86_400_000;
/** A token warns this long before it ends. */
export const WARN_DAYS = 7;

type AccountRow = typeof adAccounts.$inferSelect;
type ConnectionRow = typeof adConnections.$inferSelect;

export interface AccountView {
  id: string;
  platform: AdAccountPlatform;
  platformLabel: string;
  practice: boolean;
  /** The service the account is reached through ("Zernio"), or null. */
  via: string | null;
  remoteId: string;
  name: string;
  currency: string | null;
  timeZone: string | null;
  uses: AdAccountUse[];
  state: AccountRow["state"] | "expiring" | "unreadable";
  words: string;
  /** What is wrong and what to do, or null. */
  problem: string | null;
  /** The platform asks the company to say it accepted its customer-list terms, and whether a person has. */
  termsTick: { asked: boolean; by: string | null; at: Date | null };
  connectionId: string;
  connectedBy: string | null;
  connectedByLeft: boolean;
  connectedAt: Date;
  checkedAt: Date | null;
  expiresAt: Date | null;
}

async function stillHere(userId: string | null): Promise<boolean> {
  if (!userId) return false;
  try {
    const { decideAccess } = await import("@/lib/access/feed");
    return (await decideAccess(userId)).allow;
  } catch {
    return true;
  }
}

function viewOf(a: AccountRow, c: ConnectionRow, names: Map<string, string>, left: boolean, now: Date): AccountView {
  const limits = LIMITS[a.platform];
  const expiresAt = c.tokenExpiresAt;
  const days = expiresAt ? Math.ceil((expiresAt.getTime() - now.getTime()) / DAY_MS) : null;
  const unreadable = c.state === "connected" && !!c.credentialBox && openCredentials(c.id, c.credentialBox) === null;
  const state: AccountView["state"] =
    a.state === "removed" ? "removed" : c.state === "broken" ? "broken" : unreadable ? "unreadable" : a.state !== "ready" ? a.state : days !== null && days <= WARN_DAYS ? "expiring" : "ready";
  const words = state === "expiring" ? ACCOUNT_STATE_WORDS.expiring(Math.max(days ?? 0, 0)) : ACCOUNT_STATE_WORDS[state];
  const problem =
    state === "broken"
      ? c.state !== "broken"
        ? (a.stateDetail ?? `${limits.label} refused this account. Reconnect it.`)
        : c.platform === "zernio"
          ? ZERNIO_WORDS.keyRefused
          : (BROKEN_WORDS[c.brokenReason ?? ""]?.(limits.label) ?? `${limits.label} refused this connection. Reconnect it.`)
      : state === "unreadable"
        ? BROKEN_WORDS.unreadable!(limits.label)
        : state === "needs_terms"
          ? limits.termsWords
          : state === "not_eligible"
            ? `${limits.label} does not let this account use customer lists yet${a.stateDetail ? `: ${a.stateDetail}` : "."}`
            : state === "exclusions_only" && a.platform === "google"
              ? "Google allows targeting once an account has 90 days of history and more than 50,000 USD spent. Exclusions and observation work now."
              : state === "expiring"
                ? `This connection ends on ${expiresAt!.toISOString().slice(0, 10)}. Reconnect it before then.`
                : left
                  ? `Connected by ${c.connectedBy ? (names.get(c.connectedBy) ?? "a person") : "a person"} who no longer has access to the app. Reconnect it as yourself.`
                  : null;
  return {
    id: a.id,
    platform: a.platform,
    platformLabel: limits.label,
    practice: c.platform === "practice",
    via: c.platform === "zernio" ? ZERNIO_NAME : null,
    remoteId: a.remoteId,
    name: a.name,
    currency: a.currency,
    timeZone: a.timeZone,
    uses: a.uses,
    state,
    words,
    problem,
    termsTick: { asked: limits.termsTick, by: a.termsAcceptedBy ? (names.get(a.termsAcceptedBy) ?? null) : null, at: a.termsAcceptedAt },
    connectionId: c.id,
    connectedBy: c.connectedBy ? (names.get(c.connectedBy) ?? null) : null,
    connectedByLeft: left,
    connectedAt: c.connectedAt,
    checkedAt: a.checkedAt,
    expiresAt,
  };
}

export async function listAdAccounts(dbx: DbOrTx, now: Date = new Date()): Promise<AccountView[]> {
  const rows = await dbx.select({ a: adAccounts, c: adConnections }).from(adAccounts).innerJoin(adConnections, eq(adConnections.id, adAccounts.connectionId)).where(ne(adAccounts.state, "removed")).orderBy(asc(adAccounts.name));
  const people = [...new Set(rows.flatMap((r) => [r.c.connectedBy, r.a.termsAcceptedBy]).filter((x): x is string => Boolean(x)))];
  const names = new Map(people.length ? (await dbx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, people))).map((u) => [u.id, u.name]) : []);
  const left = new Map(await Promise.all([...new Set(rows.map((r) => r.c.connectedBy))].map(async (id) => [id, !(await stillHere(id))] as const)));
  return rows
    .map((r) => viewOf(r.a, r.c, names, left.get(r.c.connectedBy) ?? true, now))
    .sort((x, y) => PLATFORM_ORDER.indexOf(x.platform) - PLATFORM_ORDER.indexOf(y.platform) || x.name.localeCompare(y.name));
}

export async function getAdAccount(dbx: DbOrTx, id: string, now: Date = new Date()): Promise<AccountView | null> {
  return (await listAdAccounts(dbx, now)).find((a) => a.id === id) ?? null;
}

export async function openAccount(dbx: DbOrTx, id: string): Promise<Refused | { row: AccountRow; connection: ConnectionRow; conn: Conn; account: Account }> {
  const [r] = await dbx.select({ a: adAccounts, c: adConnections }).from(adAccounts).innerJoin(adConnections, eq(adConnections.id, adAccounts.connectionId)).where(eq(adAccounts.id, id)).limit(1);
  if (!r) return { error: ACCOUNT_REFUSE.notFound };
  if (r.a.state === "removed" || r.c.state === "disconnected" || !r.c.credentialBox) return { error: ACCOUNT_REFUSE.removed };
  if (!adapterFor(r.c.platform)) return { error: ACCOUNT_REFUSE.notBuilt };
  const creds = openCredentials(r.c.id, r.c.credentialBox);
  if (!creds) return { error: BROKEN_WORDS.unreadable!(LIMITS[r.a.platform].label) };
  return {
    row: r.a,
    connection: r.c,
    conn: { id: r.c.id, platform: r.c.platform, creds },
    account: { id: r.a.id, platform: r.a.platform, remoteId: r.a.remoteId, loginId: r.a.loginId, name: r.a.name, termsTicked: r.a.termsAcceptedAt !== null, config: r.a.config },
  };
}

/**
 * A platform that ended the connection breaks it, and every account under it; one that does not answer changes
 * nothing and says so.
 */
export async function checkAdAccount(db: Db, by: User | "system", id: string, opts: { now?: Date } = {}): Promise<Refused | AccountView> {
  const refused = by === "system" ? null : managerOnly(by);
  if (refused) return { error: refused };
  const now = opts.now ?? new Date();
  const opened = await openAccount(db, id);
  if ("error" in opened) return opened;
  const { conn, account, connection } = opened;
  try {
    const said = await adapterFor(conn.platform)!.checkAccount(conn, account, now);
    // A route that does not say an account's currency or zone (Zernio, for some platforms) leaves what was read before.
    await db.update(adAccounts).set({ currency: said.currency ?? opened.row.currency, timeZone: said.timeZone ?? opened.row.timeZone, state: said.state, stateDetail: said.detail, checkedAt: now }).where(eq(adAccounts.id, id));
    await db.update(adConnections).set({ checkedAt: now }).where(eq(adConnections.id, connection.id));
  } catch (err) {
    if (!isAdPlatformError(err)) throw err;
    // One account behind a key that reaches many (Zernio): only that account needs a look, in the platform's words.
    if (err.scope === "account" && (err.kind === "auth_revoked" || err.kind === "forbidden")) await db.update(adAccounts).set({ state: "broken", stateDetail: err.detail, checkedAt: now }).where(eq(adAccounts.id, id));
    else if (err.kind === "auth_revoked" || err.kind === "forbidden") await breakConnection(db, connection, err.kind, now);
    else if (err.kind === "terms") await db.update(adAccounts).set({ state: "needs_terms", checkedAt: now }).where(eq(adAccounts.id, id));
    else return { error: `${LIMITS[account.platform].label} did not answer: ${err.detail}` };
  }
  return (await getAdAccount(db, id, now)) ?? { error: ACCOUNT_REFUSE.notFound };
}

export async function breakConnection(db: Db, c: ConnectionRow, reason: string, now: Date): Promise<void> {
  if (c.state !== "connected") return;
  await db.transaction(async (tx) => {
    await tx.update(adConnections).set({ state: "broken", brokenReason: reason, brokenAt: now }).where(eq(adConnections.id, c.id));
    await writeAudit(tx, { actor: { type: "system" }, action: "paid.connection_ended", targetType: "ad_connection", targetId: c.id, meta: { platform: c.platform, why: reason } });
  });
}

/**
 * An account already connected moves to this connection (a reconnect); a connection left with no account is
 * disconnected.
 */
export async function connectChosenAccounts(db: Db, by: User, grantCookie: string | null, chosen: readonly string[], now: Date = new Date()): Promise<Refused | { connected: number; accountIds: string[] }> {
  const refused = connectRefusal(by);
  if (refused) return { error: refused };
  const grant = await openGrant(db, grantCookie, by.id, now);
  if (!grant) return { error: ACCOUNT_REFUSE.signInLost };
  const picked = grant.accounts.filter((a) => chosen.includes(a.remoteId));
  if (!picked.length) return { error: ACCOUNT_REFUSE.chooseOne };
  const ids = await db.transaction(async (tx) => {
    const connectionId = newId("acn");
    await tx.insert(adConnections).values({ id: connectionId, platform: grant.p, kind: grant.p === "zernio" ? "service_key" : "sign_in", label: grant.label, credentialBox: sealCredentials(connectionId, grant.creds), connectedBy: by.id, connectedAt: now });
    const out: string[] = [];
    const moved = new Set<string>();
    for (const p of picked) {
      const [have] = await tx.select().from(adAccounts).where(and(eq(adAccounts.platform, p.platform), eq(adAccounts.remoteId, p.remoteId), ne(adAccounts.state, "removed"))).limit(1);
      if (have) {
        moved.add(have.connectionId);
        // A reconnect: the route's own ids for the account are taken anew, the rest of its config (a practice script) kept.
        await tx.update(adAccounts).set({ connectionId, name: p.name, currency: p.currency, timeZone: p.timeZone, loginId: p.loginId, ...(p.config ? { config: { ...have.config, ...p.config } } : {}) }).where(eq(adAccounts.id, have.id));
        out.push(have.id);
        continue;
      }
      const id = newId("aac");
      await tx.insert(adAccounts).values({ id, connectionId, platform: p.platform, remoteId: p.remoteId, loginId: p.loginId, name: p.name, currency: p.currency, timeZone: p.timeZone, ...(p.config ? { config: p.config } : {}), addedBy: by.id, addedAt: now });
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.account_added", targetType: "ad_account", targetId: id, meta: { platform: p.platform } });
      out.push(id);
    }
    for (const old of moved) await endIfEmpty(tx, old, by, now, "reconnected");
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.connection_made", targetType: "ad_connection", targetId: connectionId, meta: { platform: grant.p, accounts: out.length } });
    // Used once: the grant's credentials now live sealed on the connection only.
    await dropGrant(tx, grantCookie);
    return out;
  });
  for (const id of ids) await checkAdAccount(db, "system", id, { now });
  return { connected: ids.length, accountIds: ids };
}

/** A connection with no live account left is disconnected: its sealed credentials go. */
async function endIfEmpty(dbx: DbOrTx, connectionId: string, by: User, now: Date, why: string): Promise<void> {
  const [live] = (await dbx.execute(sql`SELECT count(*)::int AS n FROM ad_accounts WHERE connection_id = ${connectionId} AND state <> 'removed'`)) as unknown as Array<{ n: number }>;
  if ((live?.n ?? 0) > 0) return;
  const [c] = await dbx.update(adConnections).set({ state: "disconnected", credentialBox: null, disconnectedBy: by.id, disconnectedAt: now }).where(and(eq(adConnections.id, connectionId), ne(adConnections.state, "disconnected"))).returning({ platform: adConnections.platform });
  if (c) await writeAudit(dbx, { actor: { type: "user", id: by.id }, action: "paid.connection_ended", targetType: "ad_connection", targetId: connectionId, meta: { platform: c.platform, why } });
}

const managerOnly = (by: User): string | null => (by.kind === "agent" || !canManage(by) ? ACCOUNT_REFUSE.manage : null);

/** Which of audiences, conversions and spend an account is used for: a person who can manage Growth. */
export async function setAccountUses(db: Db, by: User, id: string, raw: unknown): Promise<Refused | AccountView> {
  const refused = managerOnly(by);
  if (refused) return { error: refused };
  if (!Array.isArray(raw) || raw.some((u) => !USES.includes(u as AdAccountUse))) return { error: ACCOUNT_REFUSE.uses };
  const uses = USES.filter((u) => raw.includes(u));
  const [row] = await db.select().from(adAccounts).where(eq(adAccounts.id, id)).limit(1);
  if (!row) return { error: ACCOUNT_REFUSE.notFound };
  if (row.state === "removed") return { error: ACCOUNT_REFUSE.removed };
  if (uses.join() !== row.uses.join()) {
    await db.transaction(async (tx) => {
      await tx.update(adAccounts).set({ uses }).where(eq(adAccounts.id, id));
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.account_uses_changed", targetType: "ad_account", targetId: id, meta: { uses: uses.join(",") } });
      // Its spend counts in Results while it is used for spend, and only then.
      await costsFromSpend(tx, { accountId: id });
    });
  }
  return (await getAdAccount(db, id)) ?? { error: ACCOUNT_REFUSE.notFound };
}

/** A statement for the company, so never a tool's. */
export async function tickTerms(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | AccountView> {
  const refused = managerOnly(by);
  if (refused) return { error: refused };
  const [row] = await db.select().from(adAccounts).where(eq(adAccounts.id, id)).limit(1);
  if (!row) return { error: ACCOUNT_REFUSE.notFound };
  // A disconnected account says nothing for the company any more.
  if (row.state === "removed") return { error: ACCOUNT_REFUSE.removed };
  if (!LIMITS[row.platform].termsTick) return { error: ACCOUNT_REFUSE.termsTick };
  await db.transaction(async (tx) => {
    await tx.update(adAccounts).set({ termsAcceptedBy: by.id, termsAcceptedAt: now }).where(eq(adAccounts.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.terms_ticked", targetType: "ad_account", targetId: id, meta: { platform: row.platform } });
  });
  return checkAdAccount(db, by, id, { now });
}

/**
 * When it was its connection's last, the connection is disconnected and its sealed credentials deleted at once. What
 * the platform holds stays there until the company removes it.
 */
export async function disconnectAdAccount(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | { disconnected: boolean; connectionEnded: boolean }> {
  const refused = managerOnly(by);
  if (refused) return { error: refused };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(adAccounts).where(eq(adAccounts.id, id)).for("update").limit(1);
    if (!row) return { error: ACCOUNT_REFUSE.notFound };
    if (row.state === "removed") return { disconnected: false, connectionEnded: false };
    await tx.update(adAccounts).set({ state: "removed", removedAt: now }).where(eq(adAccounts.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.account_removed", targetType: "ad_account", targetId: id, meta: { platform: row.platform } });
    await endIfEmpty(tx, row.connectionId, by, now, "disconnected");
    // Its spend leaves Results as it leaves Ads, Spend.
    await costsFromSpend(tx, { accountId: id });
    const [c] = await tx.select({ state: adConnections.state }).from(adConnections).where(eq(adConnections.id, row.connectionId)).limit(1);
    return { disconnected: true, connectionEnded: c?.state === "disconnected" };
  });
}
