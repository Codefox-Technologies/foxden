import { createJobWorker, runWorkerEntrypoint } from "@codefox/shared/jobs/worker.ts";
import { enqueuePeopleSyncOnBoot } from "@/lib/access/people-from-admin";
import { orgName } from "@/lib/config/org";
import { db, type DbOrTx, sql } from "@/lib/db/client";
import { enqueueDigestsOnBoot } from "@/lib/destinations/digest";
import { provisionPartnerLeadOnBoot } from "@/lib/forms/partner-lead-provision";
import { enqueueRemindersOnBoot } from "@/lib/recipients/reminders";
import { enqueueRetentionOnBoot } from "@/lib/retention/sweep";
import { dispatchJob } from "./handlers";
import { enqueuePurgeTestOnBoot } from "./maintenance";
import { registerAllHandlers } from "./register";
import { jobOutboxQueue } from "./service";

/**
 * Worker process: leases jobs from the durable outbox and dispatches them to
 * registered handlers. The batch processor, poll loop and the entrypoint shell
 * (guard, worker id, signal drain) live in `@codefox/shared/jobs/worker.ts`;
 * `processBatch` is re-exported so tests can drive it directly. Only the
 * handler registrations and the boot enqueues below are Pampas'.
 */

const worker = createJobWorker<DbOrTx>({
  outbox: jobOutboxQueue,
  dispatch: dispatchJob,
  // Keeps the company's name warm for the emails this process writes (lib/config/org.ts): it never waits and never
  // throws, and without Admin it is a no-op.
  beforeCycle: async () => {
    orgName();
  },
});

export const { processBatch } = worker;

runWorkerEntrypoint({
  moduleUrl: import.meta.url,
  worker,
  db,
  sql,
  onBoot: () => {
    registerAllHandlers();
    return Promise.all([enqueuePurgeTestOnBoot(db), enqueueRetentionOnBoot(db), enqueueRemindersOnBoot(db), enqueueDigestsOnBoot(db), enqueuePeopleSyncOnBoot(db), provisionPartnerLeadOnBoot()]);
  },
});
