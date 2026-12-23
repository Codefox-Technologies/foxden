import { createJobWorker, runWorkerEntrypoint, startWorkerInProcess } from "@codefox/shared/jobs/worker.ts";
import { enqueuePeopleSyncOnBoot } from "@/lib/access/people-from-admin";
import { orgName } from "@/lib/config/org";
import { db, type DbOrTx, sql } from "@/lib/db/client";
import { enqueueDigestsOnBoot } from "@/lib/destinations/digest";
import { provisionPartnerLeadOnBoot } from "@/lib/forms/partner-lead-provision";
import { enqueueRemindersOnBoot } from "@/lib/recipients/reminders";
import { enqueueRetentionOnBoot } from "@/lib/retention/sweep";
import { flushSuiteEventsIfStale } from "@/lib/suite-events/producer";
import { dispatchJob } from "./handlers";
import { enqueuePurgeTestOnBoot } from "./maintenance";
import { registerAllHandlers } from "./register";
import { jobOutboxQueue } from "./service";

export const worker = createJobWorker<DbOrTx>({
  outbox: jobOutboxQueue,
  dispatch: dispatchJob,
  beforeCycle: async () => {
    // The suite event feed's flush to Admin (lib/suite-events/producer.ts): at most one every 15 seconds, one at a
    // time, inert without Admin, and it never throws (an Admin that is down must not stall the queue).
    await flushSuiteEventsIfStale();
    // Keeps the company's name warm for the emails this process writes (lib/config/org.ts): it never waits and never
    // throws, and without Admin it is a no-op.
    orgName();
  },
});

export const { processBatch } = worker;

export function onBoot(): Promise<unknown> {
  registerAllHandlers();
  return Promise.all([enqueuePurgeTestOnBoot(db), enqueueRetentionOnBoot(db), enqueueRemindersOnBoot(db), enqueueDigestsOnBoot(db), enqueuePeopleSyncOnBoot(db), provisionPartnerLeadOnBoot()]);
}

/** The in-app worker: `instrumentation.ts` calls this when WORKER_IN_APP is on. Starts one loop per process and returns at once. */
export function startInApp(): void {
  startWorkerInProcess({ worker, db, onBoot });
}

runWorkerEntrypoint({ moduleUrl: import.meta.url, worker, db, sql, onBoot });
