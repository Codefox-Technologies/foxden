import { and, eq, inArray, lt } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { pruneIdempotency } from "@codefox/shared/http/idempotency.ts";
import { idempotencyStore } from "@/lib/api/idempotency";
import { getDb } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema/job-outbox";
import { rows } from "@/lib/db/tx";
import { logError } from "@/lib/ops/log";
import { objectStore } from "@/lib/storage";
import { DAY_MS, defineRecurring } from "./recurring";
import type { DbOrTx } from "./service";

/** Done jobs and finished exports' files are kept a week; dead jobs a month, for an operator's retryJob. */
export const DONE_RETENTION_MS = 7 * DAY_MS;
export const DEAD_RETENTION_MS = 30 * DAY_MS;
/** Per statement, so one purge never holds a long transaction. */
export const PURGE_BATCH = 5_000;

/**
 * Dead jobs by run_at: the reaper clears locked_at, so it is the one timestamp every dead row has.
 * Pending, running and failed rows are never touched, however old.
 */
export async function purgeJobs(conn: DbOrTx, now = new Date(), batch = PURGE_BATCH): Promise<{ done: number; dead: number }> {
  const purge = async (status: "done" | "dead", column: typeof jobOutbox.doneAt | typeof jobOutbox.runAt, retentionMs: number) => {
    const cutoff = new Date(now.getTime() - retentionMs);
    let total = 0;
    for (;;) {
      const ids = conn.select({ id: jobOutbox.id }).from(jobOutbox).where(and(eq(jobOutbox.status, status), lt(column, cutoff))).limit(batch);
      const gone = await conn.delete(jobOutbox).where(inArray(jobOutbox.id, ids)).returning({ id: jobOutbox.id });
      total += gone.length;
      if (gone.length < batch) return total;
    }
  };
  return {
    done: await purge("done", jobOutbox.doneAt, DONE_RETENTION_MS),
    dead: await purge("dead", jobOutbox.runAt, DEAD_RETENTION_MS),
  };
}

/** A failed delete leaves the key for the next run. */
export async function purgeExports(conn: DbOrTx, now = new Date(), batch = PURGE_BATCH): Promise<number> {
  const cutoff = new Date(now.getTime() - DONE_RETENTION_MS);
  let total = 0;
  for (;;) {
    const [result] = await rows<{ removed: number }>(conn as never, sql`
      WITH expired AS (
        DELETE FROM export_job WHERE id IN (
          SELECT id FROM export_job WHERE finished_at < ${cutoff.toISOString()}::timestamptz LIMIT ${batch})
        RETURNING storage_key
      ), queued AS (
        INSERT INTO object_cleanup (storage_key)
        SELECT storage_key FROM expired WHERE storage_key IS NOT NULL ON CONFLICT DO NOTHING
      )
      SELECT count(*)::int AS removed FROM expired`);
    total += result!.removed;
    if (result!.removed < batch) break;
  }
  for (let after = "";;) {
    const pending = await rows<{ storage_key: string }>(conn as never, sql`
      SELECT storage_key FROM object_cleanup WHERE upload_id IS NULL AND storage_key > ${after} ORDER BY storage_key LIMIT ${batch}`);
    for (const { storage_key: key } of pending) {
      try {
        await objectStore().delete(key);
        await conn.execute(sql`DELETE FROM object_cleanup WHERE storage_key = ${key}`);
      } catch (e) {
        logError(`[jobs.purge] ${key} is still to be deleted`, e); // One that can't go never keeps the others
      }
    }
    if (pending.length < batch) return total;
    after = pending.at(-1)!.storage_key;
  }
}

defineRecurring({
  kind: "jobs.purge",
  everyMs: DAY_MS,
  run: async () => {
    const db = getDb();
    await purgeJobs(db);
    await purgeExports(db);
    await pruneIdempotency(idempotencyStore);
  },
});
