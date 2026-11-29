/**
 * The job queue's housekeeping (lib/ops/outbox.ts): finished jobs are deleted after the retention;
 * anything still to do, or given up on, stays. Since 0033 the notice lane consumes the write path's events
 * (docs/notifications.md), so a waiting one is still to do and stays, and a delivered one goes as any
 * finished job does. Rows are told apart by id, so other test files' rows in the same database never matter.
 */
import { inArray, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema";
import { EXTRACT_JOB, filesOutbox } from "@/lib/files/jobs";
import { MIRROR_JOB } from "@/lib/mirror/jobs";
import { emit } from "@/lib/write/events";
import { pruneOutbox } from "./outbox";

const db = () => getDb();
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

async function job(kind: string, status: string, at: Date): Promise<string> {
  const id = (kind.startsWith("library.file") || kind === MIRROR_JOB
    ? await filesOutbox.enqueueJob(db(), kind as typeof EXTRACT_JOB, { test: true })
    : await emit(db(), kind as Parameters<typeof emit>[1], { test: true }))!;
  await db().execute(sql`UPDATE job_outbox SET status = ${status}, created_at = ${at.toISOString()}, run_at = ${at.toISOString()}, done_at = ${status === "done" ? at.toISOString() : null} WHERE id = ${id}`);
  return id;
}

describe("the job queue is kept to its retention", () => {
  it("deletes old events and old finished jobs, and keeps what is recent, still to do, or given up on", async () => {
    const ids = {
      oldEvent: await job("library.version.created", "done", daysAgo(31)),
      oldFlag: await job("library.credential.flagged", "pending", daysAgo(40)),
      recentEvent: await job("library.clash.opened", "pending", daysAgo(29)),
      oldDone: await job(EXTRACT_JOB, "done", daysAgo(31)),
      oldRun: await job(MIRROR_JOB, "done", daysAgo(60)),
      recentDone: await job(EXTRACT_JOB, "done", daysAgo(2)),
      oldPending: await job(EXTRACT_JOB, "pending", daysAgo(31)),
      oldDead: await job(EXTRACT_JOB, "dead", daysAgo(90)),
    };
    const r = await pruneOutbox(db(), { retentionDays: 30 });
    expect(r.events).toBe(0);
    expect(r.done).toBeGreaterThanOrEqual(3);
    const left = new Set((await db().select({ id: jobOutbox.id }).from(jobOutbox).where(inArray(jobOutbox.id, Object.values(ids)))).map((j) => j.id));
    expect(Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, left.has(id)]))).toEqual({
      oldEvent: false,
      oldFlag: true,
      recentEvent: true,
      oldDone: false,
      oldRun: false,
      recentDone: true,
      oldPending: true,
      oldDead: true,
    });
  });
});
