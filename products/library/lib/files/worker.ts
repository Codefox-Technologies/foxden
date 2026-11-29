/**
 * The extractor service's process (design §15.1): `node --import tsx lib/files/worker.ts`, the
 * `extractor` container's command, beside the app and the collab service. It reads the app's own
 * environment (DATABASE_URL, the file store's keys, the limits); `createExtractor` is what it runs,
 * with the delivery lane beside it (lib/outbox/worker.ts), which is idle until a handler declares a kind.
 */
import { availableParallelism, hostname } from "node:os";
import { runWorkerEntrypoint } from "@codefox/shared/jobs/worker.ts";
import { env } from "@/lib/config/env";
import { getDb, pgClient } from "@/lib/db/client";
import { createMirrorScheduler } from "@/lib/mirror/scheduler";
import { createDeliveryLane, withDeliveryLane } from "@/lib/outbox/worker";
import { guideHasPages, guideOn, guideProducts, guideRepository, guideSource, refreshGuideRepository, withSuiteGuide } from "@/lib/suite-guide/guide";
import { createExtractor } from "./extractor";
import { blobStore } from "./store";

const e = env();
const mirrors = createMirrorScheduler(getDb(), {
  onRun: (spaceId, r) => {
    if (!r.ok) console.error(`[extractor] mirror ${spaceId}: ${r.message}`);
    else if (r.outcome === "mirrored") console.log(`[extractor] mirror ${spaceId} at ${r.head.slice(0, 10)}: ${r.counts.files} file(s), ${r.counts.versions} version(s), ${r.counts.trashed} to the trash`);
  },
});
// The Suite guide (lib/suite-guide/guide.ts): its docs change only with the image, so its repository is refreshed at
// boot; each organisation's space is made before a mirror poll. An image that carries no guide pages leaves it off.
const guideFor = guideProducts(process.env);
const guide = guideOn() && guideHasPages(guideSource(), guideFor);
runWorkerEntrypoint({
  moduleUrl: import.meta.url,
  worker: withDeliveryLane(createDeliveryLane(getDb()), createExtractor(getDb(), blobStore(), {
    concurrency: e.LIBRARY_EXTRACT_CONCURRENCY ?? 2 * availableParallelism(),
    retentionDays: e.LIBRARY_BLOB_RETENTION_DAYS,
    outboxRetentionDays: e.LIBRARY_OUTBOX_RETENTION_DAYS,
    deliveryRetentionDays: e.LIBRARY_MIRROR_DELIVERY_RETENTION_DAYS,
    mirrors: guide ? withSuiteGuide(getDb(), mirrors) : mirrors,
  })),
  db: getDb(),
  sql: pgClient(),
  onBoot: async () => {
    console.log(`[extractor] on ${hostname()}, store: ${blobStore().kind}`);
    if (!guide) return;
    await refreshGuideRepository({ source: guideSource(), repo: guideRepository(), products: guideFor, release: process.env.GIT_SHA?.slice(0, 10) || undefined })
      .then((sha) => console.log(`[extractor] suite guide: ${guideFor.join(", ")}${sha ? `, committed ${sha.slice(0, 10)}` : ", unchanged"}`))
      .catch((err) => console.error(`[extractor] suite guide: ${err instanceof Error ? err.message : String(err)}`));
  },
});
