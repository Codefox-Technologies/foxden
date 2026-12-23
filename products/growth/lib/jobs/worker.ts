// First: in a practice install the guard holds this process before anything can open a connection.
import "@/lib/practice-guard/boot";
import { createJobWorker, runWorkerEntrypoint, type JobWorker } from "@codefox/shared/jobs/worker.ts";
import { enqueuePeopleSyncOnBoot } from "@/lib/access/people-from-admin";
import { enqueueImportSweepOnBoot } from "@/lib/audience/imports";
import { enqueueSegmentCountsOnBoot } from "@/lib/audience/segments";
import { enqueueCampaignTickOnBoot } from "@/lib/campaigns/tick";
import { enqueueDomainChecksOnBoot } from "@/lib/mail/domains";
import { enqueueTrackingSweepOnBoot } from "@/lib/tracking/sweep";
import { enqueueSignupSweepOnBoot } from "@/lib/forms/mail";
import { enqueuePampasSyncOnBoot } from "@/lib/forms/pampas-make";
import { enqueueFennecOnBoot } from "@/lib/fennec/link";
import { enqueueHousekeepingOnBoot } from "@/lib/ops/housekeeping";
import { enqueueDestinationsTickOnBoot } from "@/lib/destinations/posts";
import { getDb, pgClient, type DbOrTx } from "@/lib/db/client";
import { dispatchJob } from "./handlers";
import { bootAreaJobs, registerAllHandlers } from "./register";
import { jobOutboxQueue, MAIN_KINDS, VIDEO_KINDS, VIDEO_LANES } from "./service";

/**
 * The worker process (`npm run worker`). It runs every kind but a campaign's send batches (`./sender.ts`), so an
 * import never waits behind a send, nor a send behind an import. A post's line that uploads a video runs in lanes
 * beside the main loop, two at a time: an upload may take many minutes. Every loop stops leasing on SIGTERM and
 * finishes what it holds first.
 */
const main = createJobWorker<DbOrTx>({
  outbox: jobOutboxQueue,
  dispatch: dispatchJob,
  kinds: MAIN_KINDS,
});
const videos = Array.from({ length: VIDEO_LANES }, () => createJobWorker<DbOrTx>({ outbox: jobOutboxQueue, dispatch: dispatchJob, kinds: VIDEO_KINDS, batchSize: 1 }));
const worker: JobWorker<DbOrTx> = {
  processBatch: main.processBatch,
  loop: async (db, workerId) => {
    await Promise.all([main.loop(db, workerId), ...videos.map((lane, i) => lane.loop(db, `${workerId}:video${i + 1}`))]);
  },
  stop: () => {
    main.stop();
    for (const lane of videos) lane.stop();
  },
};

export const { processBatch } = main;
/** The practice guard's job walk drives it. */
export const processVideoBatch = videos[0]!.processBatch;

export async function bootWorker(): Promise<void> {
  registerAllHandlers();
  await enqueuePeopleSyncOnBoot();
  await enqueueSegmentCountsOnBoot();
  await enqueueDomainChecksOnBoot();
  await enqueueCampaignTickOnBoot();
  await enqueueTrackingSweepOnBoot();
  await enqueueSignupSweepOnBoot();
  await enqueuePampasSyncOnBoot();
  await enqueueImportSweepOnBoot();
  await enqueueHousekeepingOnBoot();
  await enqueueDestinationsTickOnBoot();
  await enqueueFennecOnBoot();
  await bootAreaJobs();
}

runWorkerEntrypoint({
  moduleUrl: import.meta.url,
  worker,
  db: getDb(),
  sql: pgClient(),
  onBoot: bootWorker,
});
