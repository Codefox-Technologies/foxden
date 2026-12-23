import { desc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { jobOutbox } from "@/db/schema";

/** This file never mutates. */

type JobStatus = (typeof jobOutbox.$inferSelect)["status"];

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
