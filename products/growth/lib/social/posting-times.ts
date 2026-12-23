import { and, eq, inArray, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { posts, postingSchedules, socialAccounts } from "@/lib/db/schema";
import type { PostingTime } from "@/lib/db/schema/social";
import { isZone } from "@/lib/time/zones";
import { hhmm, minutesOf, scheduleInstants } from "./free-times";
import { POSTING_TIMES_REFUSE, QUEUE_LIMITS, SOCIAL_REFUSE } from "./words";

/**
 * An agent never sets them: it is a person's choice of when the company speaks. Changing them moves nothing: a post
 * already in the queue keeps its time.
 */

export const DAY_IDS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
export type DayId = (typeof DAY_IDS)[number];

export interface PostingTimesView {
  accountId: string;
  zone: string;
  times: PostingTime[];
  setAt: Date | null;
}

/**
 * The screen's `{ d, m }` or a tool's `{ day: "monday", time: "09:00" }`; five-minute steps, at most 10 a day and 70
 * in all.
 */
export function readTimes(raw: unknown): Refused | PostingTime[] {
  if (!Array.isArray(raw)) return { error: POSTING_TIMES_REFUSE.times };
  const seen = new Map<string, PostingTime>();
  for (const item of raw) {
    if (!item || typeof item !== "object") return { error: POSTING_TIMES_REFUSE.times };
    const o = item as { d?: unknown; m?: unknown; day?: unknown; time?: unknown };
    const d = typeof o.d === "number" ? o.d : typeof o.day === "string" ? DAY_IDS.indexOf(o.day.trim().toLowerCase() as DayId) + 1 : 0;
    const m = typeof o.m === "number" ? o.m : typeof o.time === "string" ? minutesOf(o.time.trim()) : null;
    if (!Number.isInteger(d) || d < 1 || d > 7 || m === null || !Number.isInteger(m) || m < 0 || m > 1439) return { error: POSTING_TIMES_REFUSE.times };
    if (m % 5) return { error: POSTING_TIMES_REFUSE.step };
    seen.set(`${d}:${m}`, { d, m });
  }
  const times = [...seen.values()].sort((a, b) => a.d - b.d || a.m - b.m);
  if (times.length > QUEUE_LIMITS.total) return { error: POSTING_TIMES_REFUSE.total };
  for (let d = 1; d <= 7; d++) if (times.filter((t) => t.d === d).length > QUEUE_LIMITS.perDay) return { error: POSTING_TIMES_REFUSE.perDay };
  return times;
}

export const timesOut = (times: readonly PostingTime[]) => times.map((t) => ({ day: DAY_IDS[t.d - 1]!, time: hhmm(t.m) }));

type AccountBits = Pick<typeof socialAccounts.$inferSelect, "id" | "ownerId" | "state" | "network">;

export function postingTimesRefusal(by: User, account: Pick<AccountBits, "ownerId">): string | null {
  if (by.kind === "agent") return POSTING_TIMES_REFUSE.agent;
  if (account.ownerId) return account.ownerId === by.id ? null : POSTING_TIMES_REFUSE.own;
  return canManage(by) ? null : POSTING_TIMES_REFUSE.company;
}

export async function postingTimesOf(dbx: DbOrTx, accountIds: readonly string[]): Promise<Map<string, PostingTimesView>> {
  if (!accountIds.length) return new Map();
  const rows = await dbx.select().from(postingSchedules).where(inArray(postingSchedules.accountId, [...accountIds]));
  return new Map(rows.map((r) => [r.accountId, { accountId: r.accountId, zone: r.zone, times: r.times, setAt: r.setAt }]));
}

export interface Stranded {
  id: string;
  name: string;
  at: Date;
  state: "scheduled" | "waiting";
}

/** They still go then: a person moves them, or not. */
export async function strandedQueued(dbx: DbOrTx, accountIds: readonly string[], now: Date = new Date()): Promise<Stranded[]> {
  if (!accountIds.length) return [];
  const ids = sql.join(accountIds.map((id) => sql`${id}`), sql`, `);
  const rows = await dbx
    .select({ id: posts.id, name: posts.name, state: posts.state, publishAt: posts.publishAt, askedFor: posts.askedFor, accountIds: posts.accountIds })
    .from(posts)
    .where(and(eq(posts.inQueue, true), inArray(posts.state, ["scheduled", "waiting"]), sql`${posts.accountIds} && ARRAY[${ids}]::text[]`));
  if (!rows.length) return [];
  const all = [...new Set(rows.flatMap((r) => r.accountIds))];
  const schedules = await postingTimesOf(dbx, all);
  const out: Stranded[] = [];
  for (const r of rows) {
    const at = r.state === "waiting" ? (r.askedFor ?? r.publishAt) : r.publishAt;
    if (!at || at.getTime() <= now.getTime()) continue;
    const minute = Math.floor(at.getTime() / 60_000);
    const fits = r.accountIds.every((a) => {
      const s = schedules.get(a);
      return !!s && scheduleInstants(s, new Date(at.getTime() - 60_000), new Date(at.getTime() + 60_000)).has(minute);
    });
    if (!fits) out.push({ id: r.id, name: r.name, at, state: r.state as "scheduled" | "waiting" });
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

async function accountOf(dbx: DbOrTx, id: string): Promise<AccountBits | null> {
  const [row] = await dbx.select({ id: socialAccounts.id, ownerId: socialAccounts.ownerId, state: socialAccounts.state, network: socialAccounts.network }).from(socialAccounts).where(eq(socialAccounts.id, id)).limit(1);
  return row ?? null;
}

/** `copyTo`: accounts of the same voice, each under the same rights. Nothing moves the queued posts it names. */
export async function setPostingTimes(
  db: Db,
  by: User,
  accountId: string,
  input: { zone: unknown; times: unknown; copyTo?: unknown },
  now: Date = new Date(),
): Promise<Refused | { schedule: PostingTimesView; copiedTo: string[]; stranded: Stranded[] }> {
  const account = await accountOf(db, accountId);
  if (!account) return { error: SOCIAL_REFUSE.notFound };
  if (account.state === "disconnected") return { error: SOCIAL_REFUSE.disconnected };
  const refused = postingTimesRefusal(by, account);
  if (refused) return { error: refused };
  if (!isZone(input.zone)) return { error: POSTING_TIMES_REFUSE.zone };
  const zone = input.zone;
  const times = readTimes(input.times);
  if ("error" in times) return times;
  const copyIds = input.copyTo === undefined || input.copyTo === null ? [] : Array.isArray(input.copyTo) ? [...new Set(input.copyTo.map(String))].filter((id) => id !== accountId) : null;
  if (!copyIds) return { error: "Give copy_to as a list of account ids." };
  const others: AccountBits[] = [];
  for (const id of copyIds) {
    const other = await accountOf(db, id);
    if (!other || other.state === "disconnected") return { error: SOCIAL_REFUSE.notFound };
    if (other.ownerId !== account.ownerId) return { error: POSTING_TIMES_REFUSE.copyWhose };
    const no = postingTimesRefusal(by, other);
    if (no) return { error: no };
    others.push(other);
  }
  await db.transaction(async (tx) => {
    for (const a of [account, ...others]) {
      await tx
        .insert(postingSchedules)
        .values({ accountId: a.id, zone, times, setBy: by.id, setAt: now })
        .onConflictDoUpdate({ target: postingSchedules.accountId, set: { zone, times, setBy: by.id, setAt: now } });
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "social.posting_times_set", targetType: "social_account", targetId: a.id, meta: { network: a.network, count: times.length, ...(a.id !== account.id ? { copied: true } : {}) } });
    }
  });
  return { schedule: { accountId, zone, times, setAt: now }, copiedTo: others.map((o) => o.id), stranded: await strandedQueued(db, [account.id, ...others.map((o) => o.id)], now) };
}

/** The same network and remote id, the same voice. Null once the account has times of its own. */
export async function earlierPostingTimes(dbx: DbOrTx, accountId: string): Promise<PostingTimesView | null> {
  const [account] = await dbx.select({ id: socialAccounts.id, network: socialAccounts.network, remoteId: socialAccounts.remoteId, ownerId: socialAccounts.ownerId }).from(socialAccounts).where(eq(socialAccounts.id, accountId)).limit(1);
  if (!account) return null;
  if ((await postingTimesOf(dbx, [account.id])).get(account.id)?.times.length) return null;
  const [row] = await dbx
    .select({ accountId: postingSchedules.accountId, zone: postingSchedules.zone, times: postingSchedules.times, setAt: postingSchedules.setAt })
    .from(postingSchedules)
    .innerJoin(socialAccounts, eq(socialAccounts.id, postingSchedules.accountId))
    .where(
      and(
        eq(socialAccounts.network, account.network),
        eq(socialAccounts.remoteId, account.remoteId),
        eq(socialAccounts.state, "disconnected"),
        account.ownerId ? eq(socialAccounts.ownerId, account.ownerId) : sql`${socialAccounts.ownerId} IS NULL`,
        sql`jsonb_array_length(${postingSchedules.times}) > 0`,
      ),
    )
    .orderBy(sql`${postingSchedules.setAt} DESC`)
    .limit(1);
  return row ? { accountId: row.accountId, zone: row.zone, times: row.times, setAt: row.setAt } : null;
}
