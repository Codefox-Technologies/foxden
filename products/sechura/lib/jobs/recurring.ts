import { getDb } from "@/lib/db/client";
import { registerHandler } from "./handlers";
import { enqueueJob, type DbOrTx, type JobKind, type JobQueue } from "./service";

/**
 * Each is a chain of dated, idempotent one-offs: a run's idempotency key is its slot, so booking one twice
 * is a no-op. The worker books the current slot at boot (a worker that was down catches up with one run,
 * not a backlog), and each run books the next.
 */
export interface RecurringJob {
  kind: JobKind;
  /** Slots are aligned to the Unix epoch (UTC midnight for a day). */
  everyMs: number;
  queue?: JobQueue;
  run: (payload: Record<string, unknown>) => Promise<void>;
}

export const DAY_MS = 86_400_000;

const RECURRING: RecurringJob[] = [];

export function defineRecurring(job: RecurringJob): void {
  const i = RECURRING.findIndex((r) => r.kind === job.kind);
  if (i >= 0) RECURRING[i] = job;
  else RECURRING.push(job);
}

/** Or the one after, with `next`. */
export function slotOf(job: Pick<RecurringJob, "kind" | "everyMs">, at: Date, next = false): { runAt: Date; key: string } {
  const runAt = new Date((Math.floor(at.getTime() / job.everyMs) + (next ? 1 : 0)) * job.everyMs);
  return { runAt, key: `${job.kind}:${runAt.toISOString()}` };
}

/** `null` = that slot is already booked. */
export function scheduleRecurring(conn: DbOrTx, job: RecurringJob, at = new Date(), next = false): Promise<string | null> {
  const { runAt, key } = slotOf(job, at, next);
  return enqueueJob(conn, job.kind, {}, { idempotencyKey: key, runAt, queue: job.queue });
}

export function registerRecurringHandlers(): void {
  for (const job of RECURRING) {
    registerHandler(job.kind, async (payload) => {
      try {
        await job.run(payload);
      } finally {
        // A dead slot must not be the last one. Retries converge on the same slot key.
        await scheduleRecurring(getDb(), job, new Date(), true);
      }
    });
  }
}

export async function bookRecurring(conn: DbOrTx = getDb(), at = new Date()): Promise<void> {
  for (const job of RECURRING) await scheduleRecurring(conn, job, at);
}
