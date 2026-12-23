import { createJobWorker, runWorkerEntrypoint, startWorkerInProcess } from "@codefox/shared/jobs/worker.ts";
import { enqueuePeopleSync, registerPeopleSyncHandler } from "@/lib/access/people-sync-job";
import { orgName } from "@/lib/config/org";
import { ensureFennecLink } from "@/lib/api/fennec-link";
import { ensureGrowthLink } from "@/lib/api/growth-link";
import { ensureLibraryLink } from "@/lib/api/library-link";
import { ensureSechuraLink } from "@/lib/api/sechura-link";
import { registerBulkHandlers } from "@/lib/bulk/service";
import { db, type DbOrTx, sql } from "@/lib/db/client";
import { enqueueReapSweep, registerDirectLinkHandlers } from "@/lib/directlink/service";
import { registerCompletionEmailHandler } from "@/lib/email/completion-job";
import { registerEmailHandlers } from "@/lib/email/send-job";
import { registerSealHandlers } from "@/lib/seal/pipeline";
import { registerSuiteHandlers } from "@/lib/suite/notify";
import { registerLibraryFilingHandlers } from "@/lib/library/filing";
import {
  enqueueChainReconcile,
  enqueueReminderSweep,
  enqueueTestmodePurge,
  registerSweepHandlers,
} from "@/lib/sweeps/housekeeping";
import { flushSuiteEventsIfStale } from "@/lib/suite-events/producer";
import { registerWebhookHandlers } from "@/lib/webhooks/deliver";
import { dispatchJob } from "./handlers";
import { jobOutboxQueue } from "./service";

/** Runs inside the app process (`startInApp`, WORKER_IN_APP=1) or as its own (`npm run worker`). */

export const worker = createJobWorker<DbOrTx>({
  outbox: jobOutboxQueue,
  dispatch: dispatchJob,
  // Throttled, single-flight, and never throws: Admin being down must not stall the queue.
  beforeCycle: async () => {
    await flushSuiteEventsIfStale();
    // Keeps the company's name warm for the emails this process writes. Never waits and never throws.
    orgName();
  },
});

export const { processBatch } = worker;

/** Shared by the standalone worker and the in-app one. Importing this module starts nothing. */
export function onBoot(): Promise<unknown> {
  registerEmailHandlers();
  registerCompletionEmailHandler();
  registerSealHandlers();
  registerWebhookHandlers();
  registerDirectLinkHandlers();
  registerSweepHandlers();
  registerSuiteHandlers();
  registerLibraryFilingHandlers();
  registerBulkHandlers();
  registerPeopleSyncHandler();
  // The same idempotency keys as the handlers' own re-enqueue, so restarts never stack sweeps. Every runAt is a
  // window out, which keeps healthz's due-job count at zero on a quiet instance.
  return Promise.all([
    enqueueReapSweep(db),
    enqueueReminderSweep(db),
    enqueueTestmodePurge(db),
    enqueueChainReconcile(db),
    // Only while Codefox Admin manages people (PEOPLE_MANAGED_BY=admin).
    enqueuePeopleSync(db),
    // A link that cannot be brought up to date must not stop sealing: logged, and tried again at the next start.
    ensureFennecLink(db).catch((e: { cause?: { code?: string } }) => {
      console.error(`[fennec-link] not brought up to date (${e.cause?.code ?? "unknown"}): Fennec may be refused`);
    }),
    ensureLibraryLink(db).catch((e: { cause?: { code?: string } }) => {
      console.error(`[library-link] not brought up to date (${e.cause?.code ?? "unknown"}): Vulpes Library may be refused`);
    }),
    ensureGrowthLink(db).catch((e: { cause?: { code?: string } }) => {
      console.error(`[growth-link] not brought up to date (${e.cause?.code ?? "unknown"}): Growth may be refused`);
    }),
    ensureSechuraLink(db).catch((e: { cause?: { code?: string } }) => {
      console.error(`[sechura-link] not brought up to date (${e.cause?.code ?? "unknown"}): Sechura may be refused`);
    }),
  ]);
}

/** Starts one loop per process and returns at once. */
export function startInApp(): void {
  startWorkerInProcess({ worker, db, onBoot });
}

runWorkerEntrypoint({ moduleUrl: import.meta.url, worker, db, sql, onBoot });
