import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { getDb } from "@/lib/db/client";
import { listeningSources, watchItems } from "@/lib/db/schema";
import { enqueueChainOnBoot, enqueueJob, enqueueNextRun } from "@/lib/jobs/service";
import { queueDueAi } from "./ai-runs";
import { queueDueThreads } from "./follows";
import { queueDueOwn } from "./own";
import { queueDueReplies } from "./replies";
import { setUpEnough } from "./reading";
import { OPEN_SOURCES } from "./sources";

/**
 * Every queue is keyed by the minute, so a tick run twice queues each thing once. A source's day of calls resets at
 * the UTC day's turn.
 */
export const LISTENING_TICK_MS = 60_000;

export type DueNow = (db: Db, now: Date, minute: string) => Promise<number>;

/** Only while some watch item is on. */
export const queueDueSources: DueNow = async (db, now, minute) => {
  const [anyItem] = await db.select({ id: watchItems.id }).from(watchItems).where(eq(watchItems.state, "on")).limit(1);
  // Nothing is read about anyone until a person chose to listen for something.
  if (!anyItem) return 0;
  const due = await db
    .select()
    .from(listeningSources)
    .where(
      and(
        inArray(listeningSources.id, OPEN_SOURCES.map((s) => s.id)),
        eq(listeningSources.isOn, true),
        or(isNull(listeningSources.nextReadAt), lte(listeningSources.nextReadAt, now)),
        or(isNull(listeningSources.slowedUntil), lte(listeningSources.slowedUntil, now)),
      ),
    );
  let queued = 0;
  for (const row of due) {
    if (!(await setUpEnough(db, row))) continue;
    await enqueueJob(db, "listening.read", { source: row.id }, { idempotencyKey: `listening.read:${row.id}:tick:${minute}` });
    queued++;
  }
  return queued;
};

const DUE: readonly DueNow[] = [
  queueDueSources,
  queueDueAi,

  queueDueOwn,
  queueDueThreads,
  queueDueReplies,

];

export async function enqueueListeningTickOnBoot(dbx: DbOrTx = getDb()): Promise<void> {
  await enqueueChainOnBoot(dbx, "listening.tick", "listening.tick:boot");
}

export async function runListeningTick(db: Db, jobId: string, now: Date = new Date()): Promise<number> {
  await enqueueNextRun(db, "listening.tick", jobId, new Date(now.getTime() + LISTENING_TICK_MS));
  const today = now.toISOString().slice(0, 10);
  await db.update(listeningSources).set({ callsToday: 0, callsDay: today }).where(sql`${listeningSources.callsDay} IS DISTINCT FROM ${today}::date`);
  const minute = new Date(Math.floor(now.getTime() / LISTENING_TICK_MS) * LISTENING_TICK_MS).toISOString();
  let queued = 0;
  for (const due of DUE) queued += await due(db, now, minute);
  return queued;
}
