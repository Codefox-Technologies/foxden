import { and, eq, inArray } from "drizzle-orm";
import { createJobOutbox } from "@codefox/shared/jobs/outbox.ts";
import type { DbOrTx } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

export type JobKind = "email.send" | "delivery.run" | "export.csv" | "maintenance.purge_test" | "maintenance.retention" | "file.process" | "reminder.sweep" | "digest.sweep" | "people.sync_from_admin";

const outbox = createJobOutbox<DbOrTx, JobKind, typeof jobOutbox>({
  table: jobOutbox,
  newJobId: () => newId("job"),
  // A delivery whose worker died during its final attempt never reached
  // runDelivery's final-failure branch: settle it here as that branch would.
  onReapedToDead: async (job, dbx) => {
    if (job.kind !== "delivery.run") return;
    const [row] = await dbx.select({ payload: jobOutbox.payload }).from(jobOutbox).where(eq(jobOutbox.id, job.id)).limit(1);
    const deliveryId = row?.payload?.deliveryId;
    if (typeof deliveryId !== "string") return;
    const { settleReapedDelivery } = await import("@/lib/destinations/deliver");
    await settleReapedDelivery(deliveryId);
  },
});

export const { enqueueJob, leaseJobs, reapStuckJobs } = outbox;

/** The whole outbox, for the worker. */
export const jobOutboxQueue = outbox;

/** The kinds that reschedule themselves: each run queues the next. */
type ChainKind = "maintenance.purge_test" | "maintenance.retention" | "reminder.sweep" | "digest.sweep" | "people.sync_from_admin";

/** A run that is pending, `failed` (awaiting a retry) or `running` already is the chain, so a boot adds nothing. */
export async function enqueueChainOnBoot(dbx: DbOrTx, kind: ChainKind, idempotencyKey: string): Promise<void> {
  const [live] = await dbx
    .select({ id: jobOutbox.id })
    .from(jobOutbox)
    .where(and(eq(jobOutbox.kind, kind), inArray(jobOutbox.status, ["pending", "failed", "running"])))
    .limit(1);
  if (live) return;
  await enqueueJob(dbx, kind, {}, { idempotencyKey });
}

/** Called before the run does its work, so a run that throws or a worker that dies still leaves the chain going. */
export async function enqueueNextRun(dbx: DbOrTx, kind: ChainKind, jobId: string, runAt: Date): Promise<void> {
  await enqueueJob(dbx, kind, {}, { runAt, idempotencyKey: `${kind}:after:${jobId}` });
}
