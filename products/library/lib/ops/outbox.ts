/**
 * A job given up on (`dead`) is kept: it is an alert until someone retries it. Deleted a batch at a time,
 * so a first prune never holds a long lock.
 */
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { AWAITING_CONSUMER } from "./metrics";

const BATCH = 5_000;

export interface PruneResult {
  events: number;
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
