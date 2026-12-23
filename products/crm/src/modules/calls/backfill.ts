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
  /** Calls started within this many days (default 7). */
  windowDays?: number;
  /** At most this many calls in one pass (default 5). */
  limit?: number;
  /**
   * Default is `dead` only, the one exhausted state: a `failed` job is still being retried, and clearing it
   * would reset its backoff. `done` is a terminal skip and is cleared only when a person explicitly asks.
   */
  clearStatuses?: ClearableJobStatus[];
  /** Default 6, matching the ingest enqueue. */
  maxAttempts?: number;
}

/**
 * A dead `call.transcribe` job holds the key `call-transcribe:<id>`, so clearing it and enqueuing again is
 * what re-drives it. An in-flight job is never cleared, and the enqueue then no-ops on the key, so
 * concurrent passes cannot double-drive. A no-op without transcription configured. A recent window, a
 * small batch and newest first, so an old call that always fails cannot starve recoverable ones.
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
        // A Cape call's recording_url is our own play route and Cape sends the transcript itself: never transcribe
        // one.
        ne(calls.provider, "cape"),
        // Only calls this pass can re-drive: one whose job is in a state we do not clear would be a no-op that
        // fills a slot. `idempotency_key` is unique, so either there is no job row, or a job in exactly the states
        // we clear.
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
    // Atomic, so a crash between them cannot drop the job.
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
  // `waiting` counts the calls missing a transcript whose job this pass cannot re-drive, so the operator
  // script does not report "none missing" over a window full of them.
  const [{ count: missing } = { count: 0 }] = await db
    .select({ count: dsql<number>`count(*)::int` })
    .from(calls)
    .where(
      and(
        eq(calls.connected, true),
        isNotNull(calls.recordingUrl),
        isNull(calls.transcript),
        gte(calls.startedAt, cutoff),
        // As above: never transcribe a Cape call.
        ne(calls.provider, "cape"),
      ),
    );
  return { examined: untranscribed.length, queued, waiting: Math.max(0, missing - untranscribed.length) };
}
