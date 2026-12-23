/**
 * The extractor service's loop.
 * - Extraction: leases `library.file.extract` jobs only, at most `LIBRARY_EXTRACT_CONCURRENCY` at once.
 * Each is read in a child process, so a hostile file costs a child, never this process.
 * - The sweeper, once an hour: the trash's final removal first, then blobs past retention, staged files a
 * crash left, expired links and old jobs.
 * - Mirrored spaces: `library.mirror.run` jobs and a poll every 30 s, one run at a time per mirror.
 * - Hybrid search's vectors: one pass at a time, only the sections that changed; after a refusal it waits
 * a minute.
 * SIGTERM drains: no new job is leased, and the ones running finish first.
 */
import { createJobWorker, type JobWorker } from "@codefox/shared/jobs/worker.ts";
import { deleteExpiredFrameTokens } from "@/lib/artifacts/frame-token";
import type { Db } from "@/lib/db/client";
import { MIRROR_JOB } from "@/lib/mirror/jobs";
import { MIRROR_POLL_MS, type MirrorScheduler } from "@/lib/mirror/scheduler";
import { pruneDeliveries } from "@/lib/mirror/webhook";
import { pruneOutbox } from "@/lib/ops/outbox";
import { removeDeletedSpaces } from "@/lib/spaces/lifecycle";
import { removeExpiredTrash } from "@/lib/write/trash";
import type { LibraryEmbedder } from "@/lib/ai/embedder";
import { embedPending } from "@/lib/search/embed";
import { indexMissingProperties, PROPERTIES_PASS } from "@/lib/search/index";
import { extractVersion } from "./extract";
import { FILES_JOB_KINDS, filesOutbox } from "./jobs";
import type { BlobStore } from "./store";
import { sweepBlobs } from "./sweep";
import { deleteExpiredTransfers } from "./transfer";

export interface ExtractorOptions {
  concurrency: number;
  retentionDays: number;
  /** `LIBRARY_OUTBOX_RETENTION_DAYS`; without it the queue is not pruned. */
  outboxRetentionDays?: number;
  /** `LIBRARY_MIRROR_DELIVERY_RETENTION_DAYS`; without it delivery ids are not pruned. */
  deliveryRetentionDays?: number;
  sweepEveryMs?: number;
  pollMs?: number;
  /** Mirrored spaces' runs; without it the extractor neither leases their jobs nor polls. */
  mirrors?: MirrorScheduler;
  mirrorPollMs?: number;
  /** How often a hybrid search pass runs (default 5 s), and after a refusal (default a minute). */
  embedEveryMs?: number;
  embedBackoffMs?: number;
  embedder?: LibraryEmbedder;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createExtractor(db: Db, store: BlobStore, opts: ExtractorOptions): JobWorker<Db> {
  const base = createJobWorker<Db>({
    outbox: filesOutbox,
    dispatch: async (job) => {
      if (job.kind === MIRROR_JOB) await opts.mirrors!.request(String(job.payload.spaceId));
      else await extractVersion(db, store, String(job.payload.versionId));
    },
  });
  let running = true;
  const pollMs = opts.pollMs ?? 2_000;
  const sweepEveryMs = opts.sweepEveryMs ?? 60 * 60 * 1000;
  const mirrorPollMs = opts.mirrorPollMs ?? MIRROR_POLL_MS;
  const embedEveryMs = opts.embedEveryMs ?? 5_000;
  const embedBackoffMs = opts.embedBackoffMs ?? 60_000;
  let embedding: Promise<void> | null = null;
  let nextEmbed = 0;
  function embedPass(): void {
    if (embedding || Date.now() < nextEmbed) return;
    embedding = embedPending(db, opts.embedder)
      .then((pass) => {
        nextEmbed = Date.now() + (pass.stopped ? embedBackoffMs : embedEveryMs);
        if (pass.embedded) console.log(`[extractor] embedded ${pass.embedded} page(s) for hybrid search: ${pass.sent} section(s) sent, ${pass.kept} kept`);
        if (pass.stopped) console.error(`[extractor] hybrid search's embedder refused: ${pass.stopped}`);
      })
      .catch((err) => {
        nextEmbed = Date.now() + embedBackoffMs;
        console.error("[extractor] hybrid search pass:", err);
      })
      .finally(() => (embedding = null));
  }
  const kinds = opts.mirrors ? [...FILES_JOB_KINDS, MIRROR_JOB] : FILES_JOB_KINDS;

  async function sweep(): Promise<void> {
    const trash = await removeExpiredTrash(db);
    if (trash.removed.length) console.log(`[extractor] removed ${trash.removed.length} page(s) past their 30 days in the trash`);
    // Before the blob sweeper too: a deleted space's files lose their references here, and their bytes go with the rest.
    const spaces = await removeDeletedSpaces(db);
    if (spaces.removed.length) console.log(`[extractor] removed ${spaces.removed.length} space(s) deleted more than 30 days ago`);
    const swept = await sweepBlobs(db, store, { retentionDays: opts.retentionDays });
    const links = (await deleteExpiredTransfers(db)) + (await deleteExpiredFrameTokens(db));
    if (swept.deleted.length || swept.staging || links) console.log(`[extractor] swept ${swept.deleted.length} blob(s), ${swept.staging} staged file(s), ${links} transfer and frame link(s)`);
    const jobs = opts.outboxRetentionDays ? await pruneOutbox(db, { retentionDays: opts.outboxRetentionDays }) : null;
    const deliveries = opts.deliveryRetentionDays ? await pruneDeliveries(db, { retentionDays: opts.deliveryRetentionDays }) : 0;
    if (jobs?.events || jobs?.done || deliveries) console.log(`[extractor] pruned ${jobs?.events ?? 0} event(s), ${jobs?.done ?? 0} finished job(s), ${deliveries} delivery id(s)`);
    // The pages indexed before 0069, given their front matter for property filters: all of them on the first sweep after an upgrade.
    let filled = 0;
    for (let pass = 0, n = PROPERTIES_PASS; n === PROPERTIES_PASS && pass < 100; pass++) filled += n = await indexMissingProperties(db);
    if (filled) console.log(`[extractor] indexed the properties of ${filled} page(s) indexed before 0069`);
  }

  async function loop(_db: Db, workerId: string): Promise<void> {
    console.log(`[extractor] ${workerId} started, ${opts.concurrency} at once`);
    const inFlight = new Set<Promise<void>>();
    let lastSweep = 0;
    let lastMirrorPoll = 0;
    while (running) {
      try {
        if (Date.now() - lastSweep >= sweepEveryMs) {
          lastSweep = Date.now();
          await sweep();
        }
        if (opts.mirrors && Date.now() - lastMirrorPoll >= mirrorPollMs) {
          lastMirrorPoll = Date.now();
          // Not awaited: a slow remote never holds up extraction. One poll at a time (`poll` shares it).
          opts.mirrors.poll().catch((err) => console.error("[extractor] mirror poll:", err));
        }
        // Not awaited: the model's answer never holds up extraction. One pass at a time.
        if (running) embedPass();
        await filesOutbox.reapStuckJobs(db);
        const free = opts.concurrency - inFlight.size;
        const jobs = running && free > 0 ? await filesOutbox.leaseJobs(db, workerId, free, undefined, kinds) : [];
        for (const job of jobs) {
          const done: Promise<void> = base.processBatch(db, [job]).finally(() => inFlight.delete(done));
          inFlight.add(done);
        }
        if (!jobs.length || inFlight.size >= opts.concurrency) await Promise.race([sleep(pollMs), ...inFlight]);
      } catch (err) {
        console.error("[extractor] loop error:", err);
        await sleep(pollMs);
      }
    }
    await Promise.all(inFlight);
    await embedding;
    await opts.mirrors?.drain();
  }

  return { processBatch: base.processBatch, loop, stop: () => void (running = false) };
}
