import { desc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { jobOutbox } from "@/db/schema";

/**
 * Read-only views over the durable job outbox for the Settings → Job Queue
 * admin tab (and the matching MCP tools). Enqueue/lease/complete live in
 * `service.ts`; this file never mutates.
 */

type JobStatus = (typeof jobOutbox.$inferSelect)["status"];

// Useful columns for the admin tab + detail modal — skips the lease
// bookkeeping (lockedBy/leaseGeneration/leaseExpiresAt) that only the worker
// cares about.
const JOB_COLUMNS = {
  id: jobOutbox.id,
  kind: jobOutbox.kind,
  status: jobOutbox.status,
  attempts: jobOutbox.attempts,
  maxAttempts: jobOutbox.maxAttempts,
  idempotencyKey: jobOutbox.idempotencyKey,
  lastError: jobOutbox.lastError,
  payload: jobOutbox.payload,
  runAt: jobOutbox.runAt,
  doneAt: jobOutbox.doneAt,
  createdAt: jobOutbox.createdAt,
} as const;

export type JobRow = Awaited<ReturnType<typeof listJobs>>[number];

/** Most recent jobs first, optionally filtered by status. Capped at 200. */
export async function listJobs(
  db: DbOrTx,
  opts: { status?: JobStatus; limit?: number; offset?: number } = {},
) {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 200);
  return db
    .select(JOB_COLUMNS)
    .from(jobOutbox)
    .where(opts.status ? eq(jobOutbox.status, opts.status) : undefined)
    .orderBy(desc(jobOutbox.createdAt), desc(jobOutbox.id))
    .limit(limit)
    .offset(Math.max(opts.offset ?? 0, 0));
}

export async function getJob(db: DbOrTx, id: string) {
  const [row] = await db
    .select(JOB_COLUMNS)
    .from(jobOutbox)
    .where(eq(jobOutbox.id, id))
    .limit(1);
  return row ?? null;
}
