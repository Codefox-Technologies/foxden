import { createJobOutbox } from "@codefox/shared/jobs/outbox.ts";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema";
import { instanceAlert } from "@/lib/email/templates";
import { newId } from "@/lib/ids";

/**
 * Corsac's durable job outbox (storage: `job_outbox`, `lib/db/schema/ops.ts`).
 * The queries — enqueue, SKIP LOCKED lease, lease-generation ownership,
 * backoff, reap — live in `@codefox/shared/jobs/outbox.ts`, shared with
 * Pampas. What stays here is the kind vocabulary and the dead-job ops alert.
 */

export type JobKind =
  | "email.send"
  | "email.completion"
  | "seal.terminal"
  | "seal.timestamp"
  | "chain.anchor"
  | "webhook.deliver"
  | "reminder.sweep"
  | "directlink.reap"
  | "testmode.purge"
  | "chain.reconcile"
  | "suite.notify"
  | "library.file"
  | "bulk.send"
  | "people.sync_from_admin";

export type { JobRow } from "@codefox/shared/jobs/outbox.ts";

const outbox = createJobOutbox<DbOrTx, JobKind, typeof jobOutbox>({
  table: jobOutbox,
  newJobId: () => newId("job"),
  // A job reaped straight to `dead` on its final attempt never reached its
  // handler's failure branch, so its in-handler ops alert (seal/timestamp §9)
  // never fired. Surface each one at error level — a dead seal/timestamp job
  // means no artifact and no completion email, and needs operator action —
  // and mail an operator, because nobody reads container logs at 3am.
  //
  // Instance-level, not per-document: the reaper knows a kind and an id, and
  // for kinds with no document there is no owner to address. OPS_EMAIL unset
  // leaves the console.error exactly as it was.
  onReapedToDead: async (job, db) => {
    console.error(
      `[jobs] ${job.kind} (${job.id}) reaped to DEAD after lease expiry: no ops alert fired from its handler; operator action needed`,
    );
    const opsEmail = env().OPS_EMAIL;
    // Never alert about a dead email job by sending an email: the alert would
    // be reaped to dead in its turn and alert about itself, forever.
    if (!opsEmail || job.kind === "email.send") return;
    await enqueueJob(
      db,
      "email.send",
      {
        ...instanceAlert({
          to: opsEmail,
          subject: `Corsac Sign: a background job stopped (${job.kind})`,
          body:
            `The background job ${job.id} (${job.kind}) ran out of attempts and has stopped. ` +
            `It will not run again by itself. Once you know the cause, retry it from the Jobs page.`,
        }),
      },
      // One alert per dead job, ever. The reaper is idempotent and re-runs
      // every tick; without this a job stuck in the reap path would mail on
      // every pass.
      { idempotencyKey: `ops-dead:${job.id}` },
    );
  },
});

export const { enqueueJob, leaseJobs, completeJob, failJob, reapStuckJobs, retryJob, listJobs } =
  outbox;

/** The whole outbox, for the worker. */
export const jobOutboxQueue = outbox;
