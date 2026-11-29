/**
 * The job queue's housekeeping (design §5.2, §6.5 point 3, §15.5): what `job_outbox` keeps, and for
 * how long. The extractor runs it with its hourly sweep (lib/files/extractor.ts).
 *
 * - **A write path's event with no consumer** (`AWAITING_CONSUMER`) is a record of what happened, not
 *   a backlog: no worker leases it, the metrics count it apart, no alert reads it, and it is deleted
 *   `LIBRARY_OUTBOX_RETENTION_DAYS` after it was written. Since 0033 the notice lane consumes all four,
 *   so the list is empty and they are delivered, then go as finished jobs.
 * - **A finished job** (`done`: an extraction, a mirror's run) is deleted the same number of days
 *   after it finished. One given up on (`dead`) is kept: it is an alert until someone retries it.
 *
 * Deleted a batch at a time, so a first prune of a long-lived install never holds a long lock.
 */
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { AWAITING_CONSUMER } from "./metrics";

const BATCH = 5_000;

export interface PruneResult {
  /** The write path's events deleted. */
  events: number;
  /** Finished jobs deleted. */
  done: number;
}

export async function pruneOutbox(db: Db, opts: { retentionDays: number }): Promise<PruneResult> {
  const cutoff = sql`now() - make_interval(days => ${opts.retentionDays})`;
  const kinds = sql.param([...AWAITING_CONSUMER]);
  const drain = async (where: ReturnType<typeof sql>) => {
    let total = 0;
    for (;;) {
      const gone = (await db.execute(sql`
        DELETE FROM job_outbox WHERE id IN (SELECT id FROM job_outbox WHERE ${where} LIMIT ${BATCH}) RETURNING id`)) as unknown as unknown[];
      total += gone.length;
      if (gone.length < BATCH) return total;
    }
  };
  return {
    events: await drain(sql`kind = ANY(${kinds}::text[]) AND status <> 'running' AND created_at < ${cutoff}`),
    done: await drain(sql`status = 'done' AND done_at < ${cutoff}`),
  };
}
