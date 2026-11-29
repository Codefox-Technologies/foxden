import { createJobWorker, runWorkerEntrypoint } from "@codefox/shared/jobs/worker.ts";
import { enqueuePeopleSync, registerPeopleSyncHandler } from "@/lib/access/people-sync-job";
import { orgName } from "@/lib/config/org";
import { ensureFennecLink } from "@/lib/api/fennec-link";
import { ensureLibraryLink } from "@/lib/api/library-link";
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

/**
 * Worker process: leases jobs from the durable outbox and dispatches them to
 * registered handlers. The batch processor, poll loop and the entrypoint shell
 * (guard, worker id, signal drain) live in `@codefox/shared/jobs/worker.ts`;
 * `processBatch` is re-exported so tests can drive it directly. Only the
 * handler registrations and the boot enqueues below are Corsac's.
 */

const worker = createJobWorker<DbOrTx>({
  outbox: jobOutboxQueue,
  dispatch: dispatchJob,
  // The suite event feed's flush to Admin: throttled and single-flight, inert
  // without Admin, and it never throws (a down console must not stall the queue).
  beforeCycle: async () => {
    await flushSuiteEventsIfStale();
    // Keeps the company's name warm for the emails this process writes (lib/config/org.ts): it never waits and
    // never throws, and without Admin it is a no-op.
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
    // Seed the periodic sweeps (hourly reap + reminder tick, daily test-mode
    // purge, weekly chain reconciliation) — same idempotency key shapes the
    // handlers' self-re-enqueue
    // uses, so restarts never stack sweeps. Every seed's runAt is a window
    // out, keeping healthz's DUE-only job count at zero on a quiet instance.
    return Promise.all([
      enqueueReapSweep(db),
      enqueueReminderSweep(db),
      enqueueTestmodePurge(db),
      enqueueChainReconcile(db),
      // Five-minutely, and only while Codefox Admin manages people (PEOPLE_MANAGED_BY=admin).
      enqueuePeopleSync(db),
      // A link that cannot be brought up to date must not stop sealing: logged, and tried again at the next start.
      ensureFennecLink(db).catch((e: { cause?: { code?: string } }) => {
        console.error(`[fennec-link] not brought up to date (${e.cause?.code ?? "unknown"}): Fennec may be refused`);
      }),
      ensureLibraryLink(db).catch((e: { cause?: { code?: string } }) => {
        console.error(`[library-link] not brought up to date (${e.cause?.code ?? "unknown"}): Vulpes Library may be refused`);
      }),
    ]);
  },
});
