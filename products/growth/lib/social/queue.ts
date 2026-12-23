import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { posts, postTargets } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/write";
import { tellPerson } from "@/lib/notifications/tell";
import type { Via } from "@/lib/outward/hold";
import { nextFreeTimes, scheduleInstants } from "./free-times";
import { postRight } from "./hold";
import { postingTimesOf } from "./posting-times";
import { checkPost, getPost, type PostRow, type PostView } from "./posts";
import { commitAsk, commitRelease, holdOf, postWordsStop, RELEASE_REFUSE } from "./release";
import { POST_LIMITS, POST_REFUSE, QUEUE_LIMITS, QUEUE_REFUSE } from "./words";

/**
 * The free times themselves are `./free-times.ts`'s, pure, so the browser and Add to queue work them out the same
 * way.
 */

/** A draft never takes a time; a post that did not go gives its time back. */
export async function takenTimes(dbx: DbOrTx, accountIds: readonly string[], from: Date, to: Date, exceptPostId?: string): Promise<Record<string, Date[]>> {
  const out: Record<string, Date[]> = Object.fromEntries(accountIds.map((id) => [id, []]));
  if (!accountIds.length) return out;
  const at = sql<Date>`coalesce(CASE WHEN ${posts.state} = 'waiting' THEN ${posts.askedFor} END, ${posts.publishAt})`;
  const ids = sql.join(accountIds.map((id) => sql`${id}`), sql`, `);
  const rows = await dbx
    .select({
      at,
      accounts: sql<string[]>`array(SELECT DISTINCT a FROM unnest(${posts.accountIds} || coalesce((SELECT array_agg(t.account_id) FROM post_targets t WHERE t.post_id = ${posts.id}), '{}'::text[])) a WHERE a IN (${ids}))`,
    })
    .from(posts)
    .where(
      and(
        inArray(posts.state, ["scheduled", "waiting", "publishing", "published", "partly_published"]),
        exceptPostId ? ne(posts.id, exceptPostId) : undefined,
        sql`${at} >= ${from.toISOString()}::timestamptz`,
        sql`${at} <= ${to.toISOString()}::timestamptz`,
        or(sql`${posts.accountIds} && ARRAY[${ids}]::text[]`, sql`EXISTS (SELECT 1 FROM post_targets t WHERE t.post_id = ${posts.id} AND t.account_id IN (${ids}))`),
      ),
    );
  for (const r of rows) for (const a of r.accounts ?? []) out[a]?.push(new Date(r.at));
  return out;
}

const DAY_MS = 86_400_000;

export function queueTimeWords(at: Date, zone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: zone }).formatToParts(at);
  const v = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${v("weekday")} ${v("day")} ${v("month")}, ${v("hour")}:${v("minute")}`;
}

/**
 * Read outside any lock: the press works it out again inside the accounts' locks and refuses when it is no longer the
 * time that was named.
 */
export async function queueTimeFor(dbx: DbOrTx, view: Pick<PostView, "id" | "accounts">, now: Date = new Date()): Promise<{ at: Date; zone: string } | { error: string }> {
  const ids = view.accounts.map((a) => a.id);
  const schedules = await postingTimesOf(dbx, ids);
  const taken = await takenTimes(dbx, ids, now, new Date(now.getTime() + (QUEUE_LIMITS.horizonDays + 1) * DAY_MS), view.id);
  const free = nextFreeTimes({ schedules: view.accounts.map((a) => ({ accountId: a.id, label: a.networkLabel, zone: schedules.get(a.id)?.zone ?? "UTC", times: schedules.get(a.id)?.times ?? [] })), taken, from: now });
  if ("error" in free) return { error: free.error };
  return { at: free.times[0]!, zone: schedules.get(ids[0]!)?.zone ?? "UTC" };
}

/** In id order, so two adds to overlapping accounts queue one after the other and never take the same time. */
export async function lockPostingTimes(tx: Tx, accountIds: readonly string[]): Promise<void> {
  for (const id of [...new Set(accountIds)].sort()) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`posting:${id}`}))`);
}

export const queueMoved = (at: Date, zone: string) => `The next free posting time changed while you looked: it is now ${queueTimeWords(at, zone)}. Look again.`;

export type Queued = { post: PostRow; at: Date; zone: string; waits: boolean };

/**
 * The release rules are Schedule's. The time is worked out inside the accounts' advisory locks; a press is refused
 * when the time it showed (`atShown`) or the version it drew has moved, so what goes is what the person saw.
 */
export async function queuePost(db: Db, by: User, id: string, input: { via: Via; version?: number; note?: unknown; atShown?: unknown }, now: Date = new Date()): Promise<Refused | Queued> {
  const view = await getPost(db, by, id);
  if (!view) return { error: POST_REFUSE.notFound };
  const right = await postRight(db, by, holdOf(view), input.via);
  if (typeof right === "object") return right;
  if (view.state === "waiting") return { error: right === "ask" ? RELEASE_REFUSE.alreadyAsked : RELEASE_REFUSE.onItsPage };
  if (view.state === "publishing") return { error: RELEASE_REFUSE.publishing };
  if (view.state === "published") return { error: RELEASE_REFUSE.gone };
  if (view.state === "partly_published" || view.state === "failed") return { error: QUEUE_REFUSE.again };
  if (view.state === "scheduled") return { error: QUEUE_REFUSE.scheduled };
  if (input.version !== undefined && input.version !== view.version) return { error: QUEUE_REFUSE.changed };
  const shown = input.atShown === undefined || input.atShown === null || input.atShown === "" ? null : new Date(String(input.atShown));
  if (shown && Number.isNaN(shown.getTime())) return { error: QUEUE_REFUSE.changed };
  const note = right === "ask" && typeof input.note === "string" && input.note.trim() ? input.note.trim() : null;
  if (note && note.length > POST_LIMITS.note) return { error: RELEASE_REFUSE.noteLong };
  const { stop } = checkPost(view);
  if (stop) return { error: stop };
  const words = await postWordsStop(db, view);
  if (words) return { error: words };

  return db.transaction(async (tx) => {
    await lockPostingTimes(tx, view.accounts.map((a) => a.id));
    const [locked] = await tx.select().from(posts).where(eq(posts.id, id)).for("update").limit(1);
    if (!locked || locked.state !== view.state || locked.version !== view.version || locked.updatedAt.getTime() !== view.updatedAt.getTime()) return { error: QUEUE_REFUSE.changed };
    const next = await queueTimeFor(tx, view, now);
    if ("error" in next) return next;
    if (shown && shown.getTime() !== next.at.getTime()) return { error: queueMoved(next.at, next.zone) };
    const post =
      right === "release"
        ? await commitRelease(tx, view, by, next.at, input.via, now, { inQueue: true }, { action: "post.queued" })
        : await commitAsk(tx, view, by, next.at, note, now, { inQueue: true, action: "post.queue_asked" });
    return { post, at: next.at, zone: next.zone, waits: right === "ask" };
  });
}

const ONLY_HERE = (id: string) =>
  sql`${posts.state} = 'scheduled' AND NOT EXISTS (SELECT 1 FROM post_targets t WHERE t.post_id = ${posts.id} AND t.account_id <> ${id}) AND (EXISTS (SELECT 1 FROM post_targets t WHERE t.post_id = ${posts.id} AND t.account_id = ${id}) OR ${posts.accountIds} = ARRAY[${id}]::text[])`;
export async function disconnectSummaries(dbx: DbOrTx, accountIds: readonly string[]): Promise<Map<string, { drafted: number; elsewhere: number; waiting: number }>> {
  const out = new Map(accountIds.map((id) => [id, { drafted: 0, elsewhere: 0, waiting: 0 }]));
  if (!accountIds.length) return out;
  const rows = await dbx
    .select({
      state: posts.state,
      accounts: sql<string[]>`array(SELECT DISTINCT a FROM unnest(CASE WHEN EXISTS (SELECT 1 FROM post_targets t WHERE t.post_id = ${posts.id}) THEN (SELECT array_agg(t.account_id) FROM post_targets t WHERE t.post_id = ${posts.id}) ELSE ${posts.accountIds} END) a)`,
    })
    .from(posts)
    .where(inArray(posts.state, ["scheduled", "waiting"]));
  for (const r of rows) {
    for (const id of r.accounts ?? []) {
      const s = out.get(id);
      if (!s) continue;
      if (r.state === "waiting") s.waiting++;
      else if (r.accounts.length === 1) s.drafted++;
      else s.elsewhere++;
    }
  }
  return out;
}

/**
 * In a disconnect's transaction: its time kept, and whoever released it is told. Stopping is never held. A post going
 * elsewhere too keeps its schedule and leaves this account out.
 */
export async function unscheduleOnlyOn(tx: Tx, account: { id: string; label: string }, now: Date): Promise<number> {
  const rows = await tx.select({ id: posts.id, name: posts.name, releasedBy: posts.releasedBy }).from(posts).where(ONLY_HERE(account.id)).for("update");
  for (const p of rows) {
    await tx.delete(postTargets).where(and(eq(postTargets.postId, p.id), eq(postTargets.attempts, 0)));
    await tx.update(posts).set({ state: "draft", frozen: null, frozenVersion: null, inQueue: false, updatedAt: now }).where(eq(posts.id, p.id));
    await writeAudit(tx, { actor: { type: "system" }, action: "post.unscheduled", targetType: "post", targetId: p.id, meta: { reason: "account_disconnected" } });
    await tellPerson(tx, p.releasedBy, {
      topic: "trouble",
      tone: "warning",
      title: `"${p.name}" was taken off the schedule`,
      body: `Its only account, ${account.label}, was disconnected. It is a draft again, its time kept.`,
      href: `/posts/${p.id}`,
      groupKey: `post-off:${p.id}`,
    });
  }
  return rows.length;
}

export async function queueOffer(dbx: DbOrTx, view: Pick<PostView, "id" | "accounts">, now: Date = new Date()): Promise<{ at: string } | { error: string; missing: string | null } | null> {
  if (!view.accounts.length) return null;
  const next = await queueTimeFor(dbx, view, now);
  if (!("error" in next)) return { at: next.at.toISOString() };
  const schedules = await postingTimesOf(dbx, view.accounts.map((a) => a.id));
  const bare = view.accounts.find((a) => !schedules.get(a.id)?.times.length);
  return { error: next.error, missing: bare?.networkLabel ?? null };
}

export async function queuedIds(dbx: DbOrTx, ids: readonly string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await dbx.select({ id: posts.id }).from(posts).where(and(inArray(posts.id, [...ids]), eq(posts.inQueue, true), inArray(posts.state, ["scheduled", "waiting"])));
  return new Set(rows.map((r) => r.id));
}

export interface FreeSlot {
  at: string;
  accountIds: string[];
  labels: string[];
}

/** Never moves or makes anything. */
export async function freeSlotsBetween(dbx: DbOrTx, accounts: ReadonlyArray<{ id: string; label: string }>, from: Date, to: Date, now: Date = new Date()): Promise<FreeSlot[]> {
  if (!accounts.length) return [];
  const start = new Date(Math.max(from.getTime(), now.getTime() + 2 * 60_000));
  if (start >= to) return [];
  const ids = accounts.map((a) => a.id);
  const [schedules, taken] = await Promise.all([postingTimesOf(dbx, ids), takenTimes(dbx, ids, start, to)]);
  const byMinute = new Map<number, string[]>();
  for (const a of accounts) {
    const s = schedules.get(a.id);
    if (!s?.times.length) continue;
    const busy = new Set((taken[a.id] ?? []).map((t) => Math.floor(t.getTime() / 60_000)));
    for (const m of scheduleInstants(s, new Date(start.getTime() - 1), to)) if (!busy.has(m) && m * 60_000 < to.getTime()) byMinute.set(m, [...(byMinute.get(m) ?? []), a.id]);
  }
  const label = new Map(accounts.map((a) => [a.id, a.label]));
  return [...byMinute].sort((a, b) => a[0] - b[0]).map(([m, accountIds]) => ({ at: new Date(m * 60_000).toISOString(), accountIds, labels: [...new Set(accountIds.map((id) => label.get(id)!))] }));
}

/**
 * Through `movePost`, so a member's press asks, per post. A post waiting for a person is not moved: its asked time is
 * the asker's.
 */
export async function moveStranded(
  db: Db,
  by: User,
  accountIds: readonly string[],
  via: Via,
  seen: Readonly<Record<string, string>>,
  now: Date = new Date(),
): Promise<Refused | { moved: number; asked: number; waiting: number; changed: number; refused: string[] }> {
  const { strandedQueued } = await import("./posting-times");
  const { movePost } = await import("./release");
  const out = { moved: 0, asked: 0, waiting: 0, changed: 0, refused: [] as string[] };
  const stranded = new Map((await strandedQueued(db, accountIds, now)).map((s) => [s.id, s]));
  // Only the posts the person was told of, each while still at the time they were told: one stranded since is never
  // swept in.
  for (const [id, at] of Object.entries(seen)) {
    const s = stranded.get(id);
    if (!s || s.at.toISOString() !== at) {
      out.changed++;
      continue;
    }
    if (s.state === "waiting") {
      out.waiting++;
      continue;
    }
    const view = await getPost(db, by, s.id);
    if (!view) continue;
    const next = await queueTimeFor(db, view, now);
    if ("error" in next) {
      out.refused.push(`${s.name}: ${next.error}`);
      continue;
    }
    const done = await movePost(db, by, s.id, { at: next.at }, via, now, { inQueue: true });
    if ("error" in done) out.refused.push(`${s.name}: ${done.error}`);
    else if (done.item.state === "waiting") out.asked++;
    else out.moved++;
  }
  return out;
}
