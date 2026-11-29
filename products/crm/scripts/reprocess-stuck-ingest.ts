/**
 * Rectify stuck ingestion — an on-demand operator lever for two failure modes
 * that leave a real call invisibly "processing":
 *
 *   1. Webhook deliveries stranded in a non-`processed` state (`pending`/`failed`).
 *      Enqueues a fresh `webhook.process` job for each. `processDelivery` is
 *      idempotent (the call insert is `onConflictDoNothing` on the provider call
 *      id), so re-driving a delivery whose call already exists is a safe no-op —
 *      and one whose call never got created (e.g. the CloudTalk `direction: null`
 *      dead-letters) is finally ingested now that the ingest path tolerates it.
 *
 *   2. Connected calls that have a `recording_url` but no `transcript` — e.g.
 *      calls ingested BEFORE call transcription (`CALL_TRANSCRIPTION`) was on,
 *      so no `call.transcribe` job was ever enqueued. Enqueues one now (best
 *      effort: an expired recording URL just skips, harmlessly).
 *
 * Idempotent across runs: stable idempotency keys mean re-running never piles up
 * duplicate jobs. The outbox owns ret/backoff from there.
 *
 * Usage (inside the worker container, which has tsx + DATABASE_URL):
 *   docker compose exec worker npx tsx scripts/reprocess-stuck-ingest.ts
 */
import { inArray } from "drizzle-orm";
import { db, sql } from "../src/db/client";
import { webhookDeliveries } from "../src/db/schema";
import { redriveUntranscribedCalls } from "../src/modules/calls/backfill";
import { enqueueJob } from "../src/modules/jobs/service";

// Only backfill recent calls. Transcribing an old call isn't transcript-only: a
// successful pass enqueues signal extraction, which rewrites the call's timeline
// activity body with AI notes and feeds deal signals/predictions. Bounding the
// window (and the batch) keeps this operator lever from flooding the single STT
// worker or silently churning historical timelines/predictions. The scheduled
// `call.transcribe_backfill` self-heal runs the same lever hourly with a tighter
// window; this on-demand run reaches further back and also re-drives terminal
// `done` skips (an operator asking for it explicitly).
const BACKFILL_WINDOW_DAYS = 30;
const BACKFILL_LIMIT = 200;

async function main(): Promise<void> {
  // 1) Re-drive every delivery that is `pending` or `failed`. Not `skipped`: that
  //    is a decision the processor made on purpose, and re-deciding it later is
  //    exactly what must not happen to a document view.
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

  // 2) Backfill transcription for connected calls with a recording but no
  // transcript — including terminal `done` skips, which the scheduled self-heal
  // leaves alone (an operator running this is explicitly asking to retry them).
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
        (waiting ? `, ${waiting} more already have a job in flight or dead — those need get_job, not a re-drive.` : "."),
    );
  }

  await sql.end();
}

main().catch(async (err) => {
  console.error(err);
  await sql.end();
  process.exit(1);
});
