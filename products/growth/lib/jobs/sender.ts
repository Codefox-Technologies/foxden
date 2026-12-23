// First: in a practice install the guard holds this process before anything can open a connection.
import "@/lib/practice-guard/boot";
import { createJobWorker, runWorkerEntrypoint } from "@codefox/shared/jobs/worker.ts";
import { getDb, pgClient, type DbOrTx } from "@/lib/db/client";
import { dispatchJob } from "./handlers";
import { registerSendingHandlers } from "./register";
import { jobOutboxQueue, SENDING_KINDS } from "./service";

/**
 * The sending worker (`npm run sender`): the one process that hands campaigns' mail to the mail service, so the pace
 * it keeps (`lib/campaigns/pace.ts`) is the box's whole pace. It leases only send batches, so two campaigns sending
 * at once take turns batch by batch.
 */
const worker = createJobWorker<DbOrTx>({
  outbox: jobOutboxQueue,
  dispatch: dispatchJob,
  kinds: SENDING_KINDS,
  batchSize: 25,
});

export const { processBatch } = worker;

runWorkerEntrypoint({
  moduleUrl: import.meta.url,
  worker,
  db: getDb(),
  sql: pgClient(),
  onBoot: async () => {
    registerSendingHandlers();
  },
});
