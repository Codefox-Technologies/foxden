import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  ne,
  notExists,
  notInArray,
  sql,
  sql as dsql,
} from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { calls, jobOutbox } from "@/db/schema";
import { features } from "@/config/env";
import { enqueueJob } from "@/modules/jobs/service";

/** Job states a re-drive may clear before re-enqueuing on the same key. */
type ClearableJobStatus = "dead" | "failed" | "done";

interface RedriveOptions {
  /** Only touch calls started within this many days (default 7). */
  windowDays?: number;
  /** Cap how many calls we re-drive in one pass (default 5). */
  limit?: number;
  /**
   * Which transcribe-job states to clear before re-enqueuing. Default is `dead`
   * only — the sole exhausted-retry state (`failJob` sets `dead` when
   * `attempts >= maxAttempts`, else `failed` with a backoff the worker retries on
   * its own, so clearing `failed` would just reset its backoff). `done` is a
   * terminal SKIP ("too large" / "not audio" / "no speech") and is never cleared
   * automatically; the on-demand operator lever passes `["dead","failed","done"]`
   * to force everything (a human explicitly asking).
   */
  clearStatuses?: ClearableJobStatus[];
  /** Attempts for the re-enqueued job (default 6, matching the ingest enqueue). */
  maxAttempts?: number;
}

/**
 * Resurrect transcription for connected calls that have a recording but no
 * transcript — the automatic backstop against a `call.transcribe` job that
 * exhausted its retries and went `dead` (e.g. a long call that timed out before
 * the STT timeout was raised, or a transient Groq/network outage). Without this,
 * a dead job stays dead forever unless a human runs the operator script.
 *
 * For each matching call: clear its cleared-status transcribe job on the stable
 * key (`call-transcribe:<id>`) and re-enqueue it, atomically. A previous dead
 * attempt holds that key, so the clear-then-enqueue is what actually re-drives it;
 * an in-flight (`pending`/`running`) job is never in `clearStatuses`, so it is
 * never cleared and the enqueue no-ops on the key — concurrent passes can't
 * double-drive. No-op when STT is unconfigured.
 *
 * Bounded by design (recent window + small batch, newest-first so an old
 * permanently-failing call can't starve the budget away from freshly recoverable
 * ones) so it can't flood the single STT worker or churn historical
 * timelines/predictions (a successful pass also enqueues signal extraction, which
 * rewrites the call's timeline notes).
 */
export async function redriveUntranscribedCalls(
  db: DbOrTx,
  opts: RedriveOptions = {},
): Promise<{ examined: number; queued: number; waiting: number }> {
  if (!features.callTranscription()) return { examined: 0, queued: 0, waiting: 0 };

  const windowDays = opts.windowDays ?? 7;
  const limit = opts.limit ?? 5;
  const clearStatuses = opts.clearStatuses ?? ["dead"];
  const maxAttempts = opts.maxAttempts ?? 6;
  const cutoff = new Date(Date.now() - windowDays * 86_400_000);

  const untranscribed = await db
    .select({ id: calls.id, recordingUrl: calls.recordingUrl })
    .from(calls)
    .where(
      and(
        eq(calls.connected, true),
        isNotNull(calls.recordingUrl),
        isNull(calls.transcript),
        gte(calls.startedAt, cutoff),
        // A Cape call's recording_url is our own play route and Cape sends the
        // transcript itself (stage 9): never self-transcribe one.
        ne(calls.provider, "cape"),
        // Only calls this pass can actually re-drive. A transcribe job parked in
        // a state we do not clear — in-flight `pending`/`running`, a live
        // `failed` the worker is already retrying on its own backoff, a terminal
        // `done` skip — makes the clear-then-enqueue below a no-op, so without
        // this five such rows at the top of the window filled every slot and
        // starved the calls that were genuinely recoverable. `idempotency_key`
        // is unique, so "no non-clearable job on the key" means either no job row
        // at all (the enqueue creates one) or a job in exactly the states we clear.
        notExists(
          db
            .select({ one: sql`1` })
            .from(jobOutbox)
            .where(
              and(
                eq(jobOutbox.idempotencyKey, sql`'call-transcribe:' || ${calls.id}`),
                notInArray(jobOutbox.status, clearStatuses),
              ),
            ),
        ),
      ),
    )
    .orderBy(desc(calls.startedAt))
    .limit(limit);

  let queued = 0;
  for (const c of untranscribed) {
    if (!c.recordingUrl) continue; // isNotNull filters this; the guard narrows the type
    // Clear + re-enqueue atomically so a crash between them can't drop the job.
    const jobId = await db.transaction(async (tx) => {
      await tx
        .delete(jobOutbox)
        .where(
          and(
            eq(jobOutbox.idempotencyKey, `call-transcribe:${c.id}`),
            inArray(jobOutbox.status, clearStatuses),
          ),
        );
      return enqueueJob(
        tx,
        "call.transcribe",
        { callId: c.id, audioUrl: c.recordingUrl },
        { idempotencyKey: `call-transcribe:${c.id}`, maxAttempts },
      );
    });
    if (jobId) queued++;
  }
  // `waiting` is what the notExists predicate above filtered out: calls that
  // ARE missing a transcript but whose job this pass cannot re-drive because it
  // is still in flight (or already dead). Counted separately so narrowing the
  // candidates does not make the operator script report "none missing" over a
  // window that is full of them — that diagnosis is the reason the script exists.
  const [{ count: missing } = { count: 0 }] = await db
    .select({ count: dsql<number>`count(*)::int` })
    .from(calls)
    .where(
      and(
        eq(calls.connected, true),
        isNotNull(calls.recordingUrl),
        isNull(calls.transcript),
        gte(calls.startedAt, cutoff),
        // A Cape call's recording_url is our own play route and Cape sends the
        // transcript itself (stage 9): never self-transcribe one.
        ne(calls.provider, "cape"),
      ),
    );
  return { examined: untranscribed.length, queued, waiting: Math.max(0, missing - untranscribed.length) };
}
