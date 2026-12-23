import { createJobOutbox } from "@codefox/shared/jobs/outbox.ts";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema";
import { instanceAlert } from "@/lib/email/templates";
import { newId } from "@/lib/ids";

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
  // A job reaped to `dead` never reached its handler's failure branch, so its own alert never fired. A dead seal
  // or timestamp job means no artifact and no completion email, so it is logged at error level and an operator
  // is mailed (OPS_EMAIL).
  onReapedToDead: async (job, db) => {
    console.error(
      `[jobs] ${job.kind} (${job.id}) reaped to DEAD after lease expiry: no ops alert fired from its handler; operator action needed`,
    );
    const opsEmail = env().OPS_EMAIL;
    // Never alert about a dead email job by email: the alert would die in its turn and alert about itself,
    // forever.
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
            `It will not run again by itself. Once you know the cause, open the document it was about and choose Try again.`,
        }),
      },
      // One alert per dead job, ever: the reaper runs again every tick.
      { idempotencyKey: `ops-dead:${job.id}` },
    );
  },
});

export const { enqueueJob, leaseJobs, completeJob, failJob, reapStuckJobs, retryJob } =
  outbox;

export const jobOutboxQueue = outbox;
