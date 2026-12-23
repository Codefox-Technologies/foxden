/**
 * Re-drive ingestion that is stuck: webhook deliveries left `pending` or `failed`, and connected calls
 * with a recording but no transcript. Safe to run again: `processDelivery` is idempotent and the job keys
 * are stable.
 *
 *   docker compose exec worker npx tsx scripts/reprocess-stuck-ingest.ts
 */
import { inArray } from "drizzle-orm";
import { db, sql } from "../src/db/client";
import { webhookDeliveries } from "../src/db/schema";
import { redriveUntranscribedCalls } from "../src/modules/calls/backfill";
import { enqueueJob } from "../src/modules/jobs/service";

// Bounded, because a transcription also queues signal extraction, which rewrites the call's timeline entry
// and feeds predictions. Reaches further back than the hourly `call.transcribe_backfill`.
const BACKFILL_WINDOW_DAYS = 30;
const BACKFILL_LIMIT = 200;

async function main(): Promise<void> {
  // Not `skipped`: the processor decided that on purpose, and re-deciding it is what must not happen to a
  // document view.
  const stuck = await db
    .select({ id: webhookDeliveries.id, source: webhookDeliveries.source })
    .from(webhookDeliveries)
    .where(inArray(webhookDeliveries.status, ["pending", "failed"]));

  let redriven = 0;
  for (const d of stuck) {
    const jobId = await enqueueJob(
      db,
      "webhook.process",
      { deliveryId: d.id },
      { idempotencyKey: `webhook-reprocess:${d.id}` },
    );
    if (jobId) redriven++;
    console.log(`  delivery ${d.id} (${d.source}) → ${jobId ? "re-enqueued" : "already queued"}`);
  }
  console.log(`Deliveries: ${stuck.length} not processed, ${redriven} re-enqueued.`);

  // Includes terminal `done` skips, which the hourly job leaves alone: running this asks to retry them.
  const { examined, queued, waiting } = await redriveUntranscribedCalls(db, {
    windowDays: BACKFILL_WINDOW_DAYS,
    limit: BACKFILL_LIMIT,
    clearStatuses: ["dead", "failed", "done"],
  });
  if (examined === 0 && waiting === 0) {
    console.log("Transcripts: none missing (or call transcription is off — see CALL_TRANSCRIPTION).");
  } else {
    console.log(
      `Transcripts: ${examined} re-drivable call(s) in the last ${BACKFILL_WINDOW_DAYS}d missing a transcript (cap ${BACKFILL_LIMIT}), ${queued} transcribe job(s) enqueued` +
        (waiting ? `, ${waiting} more already have a job in flight or dead, see Settings, Background work, not a re-drive.` : "."),
    );
  }

  await sql.end();
}

main().catch(async (err) => {
  console.error(err);
  await sql.end();
  process.exit(1);
});
