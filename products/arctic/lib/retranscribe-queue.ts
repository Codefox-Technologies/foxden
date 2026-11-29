import "server-only";
import { retryDelayMs } from "@codefox/shared/jobs/retry.ts";
import {
  getMeetingById,
  listPendingRetranscribeIds,
  listTranscriptAfter,
  swapTranscriptSegments,
  upsertMeeting,
} from "./db";
import { botServiceSecret } from "./deployment";
import { correctionLlmConfig } from "./corrections-config";
import { runCorrectionPass, type CorrectionPassResult } from "./corrections-run";
import { enqueueEnhance } from "./enhance-queue";
import { publish } from "./live";
import { attributeFullTranscript, decideRetranscribe, validateFullTranscript } from "./retranscribe-attribute";
import { postAndWait, type LongPostAnswer } from "./long-post";
import { deleteRecordingFile, recordingName, recordingOrigin } from "./recording-proxy";
import { announceMeetingEnded } from "./suite-events";
import type { Meeting, MeetingFullAudio, RetranscribeState, TranscriptSegment } from "./types";

/**
 * In-process background queue for the post-meeting re-transcribe pass
 * (ARC-165), a structural twin of the enhance queue (lib/enhance-queue.ts):
 * the meeting row is the queue (the pass state lives on the meeting doc), one
 * job at a time, boot recovery re-enqueues what a deploy roll or crash left
 * queued/running. NOT the suite's shared outbox, for the same reasons the
 * enhance queue names; this one waits on the STT server's deferred tier
 * for minutes at a time, which no lease wants to model.
 *
 * The job: have the bot-service that ran the call transcribe its whole-call
 * capture in one request and hand back the segments (audio over 30 s IS the
 * server's low-priority deferred tier, so live chunks keep their slot; no
 * flag needed). The app builds no transcription form of its own: bot-service
 * is the suite's one speech-to-text client (packages/shared's
 * feature-services parity test), the audio never leaves the box that recorded
 * it, and the pass goes through the same door as the live chunks. The result
 * is shifted onto the live timeline, re-attributed speakers from the live
 * transcript, validated, and swapped in atomically. After a successful swap
 * the local-LLM correction pass runs (ARC-162, below: feature-gated, never
 * allowed to cost the meeting its notes), then the notes are re-queued. On
 * ANY failure: an unreachable bot-service, a busy server, a pass that fails
 * validation. The live transcript is untouched and the failure is stamped on
 * the meeting; the
 * notes then run (or re-run) on the transcript that stands, exactly as they
 * would have without the pass. One in-process retry backs the first failure
 * (the enhance queue's budget): a bot-service restart mid-pass is worth one
 * more go before the pass gives up on its own transcript.
 */

/** The pass state, as it is stamped between steps. */
function stamp(state: RetranscribeState["state"], error?: string): RetranscribeState {
  return { state, ...(error ? { error } : {}), updatedAt: new Date().toISOString() };
}

interface QueueState {
  pending: string[];
  running: string | null;
  retried: Set<string>;
}

// globalThis so dev hot-reload and route-bundle duplication share one queue
// (the same pattern as lib/enhance-queue.ts / lib/live.ts).
const globalForRetranscribe = globalThis as unknown as { __retranscribeQueue?: QueueState };
function q(): QueueState {
  return (globalForRetranscribe.__retranscribeQueue ??= { pending: [], running: null, retried: new Set() });
}

function publishMeeting(m: Meeting): void {
  if (m.orgId) publish(m.orgId, { topic: "meeting", id: m.id });
}

/**
 * Queue the pass for a finished meeting. When there is nothing to run (no
 * capture published, a rejoin's two captures, an install that turned the pass
 * off bot-side, a pass already done or in flight) this is exactly
 * `enqueueEnhance(meetingId)`, the behaviour meetings had before the pass
 * existed. Returns the meeting as persisted, or null when nothing was queued:
 * no notes are coming, and the caller may announce the end.
 */
export async function enqueueRetranscribe(meetingId: string): Promise<Meeting | null> {
  const m = await getMeetingById(meetingId);
  if (!m) return null;
  if (decideRetranscribe(m) !== "run") return enqueueEnhance(meetingId);

  const state = q();
  if (state.running === meetingId || state.pending.includes(meetingId)) return m;
  state.retried.delete(meetingId); // a fresh pass earns a fresh retry budget
  const next: Meeting = { ...m, retranscribe: stamp("queued") };
  await upsertMeeting(next);
  publishMeeting(next);
  state.pending.push(meetingId);
  void pump();
  return next;
}

async function pump(): Promise<void> {
  const state = q();
  if (state.running) return;
  const id = state.pending.shift();
  if (!id) return;
  state.running = id;
  try {
    await runJob(id);
  } catch (err) {
    console.error(`[retranscribe] job for meeting ${id} threw:`, err instanceof Error ? err.message : err);
  } finally {
    state.running = null;
    void pump();
  }
}

async function runJob(meetingId: string): Promise<void> {
  const m = await getMeetingById(meetingId);
  if (!m) return;
  const running: Meeting = { ...m, retranscribe: stamp("running") };
  await upsertMeeting(running);
  publishMeeting(running);

  // True once the swap has landed: from then on the transcript is the good
  // one, and a later throw must never re-queue the pass or stamp it failed.
  let swapped = false;
  try {
    // decideRetranscribe gated the enqueue on exactly one capture; a meeting
    // edited between enqueue and run is handled honestly rather than assumed.
    const capture = (m.fullAudio ?? [])[0];
    if (!capture) throw new Error("the call's full recording is gone");

    const stt = await transcribeFullAudio(m, capture);
    // The speaker timeline IS the live transcript, so it is read at its
    // freshest (the bot's last lines can land after the pass was queued).
    const timeline = await readTranscriptTimeline(meetingId);
    const skewSec = (capture.captureSkewMs ?? 0) / 1000;
    const segments = attributeFullTranscript(timeline, stt.segments, skewSec);
    const liveChars = timeline.reduce((n, s) => n + s.text.length, 0);
    const verdict = validateFullTranscript(segments, stt.durationSec, liveChars);
    if (!verdict.ok) throw new Error(verdict.reason);

    // The point of no return is behind us: the swap replaces the transcript,
    // and everything after it only tidies up around the new one. A kept count
    // of 0 is the meeting having been deleted under the pass (the swap answers
    // 0 without touching anything) OR every new line sitting inside a redacted
    // span; the meeting's existence tells the two apart. Deleted: nothing left
    // to stamp. Alive: an extreme but honest outcome, an empty transcript the
    // notes step then skips as trivial.
    const kept = await swapTranscriptSegments(meetingId, segments);
    swapped = true;
    if (kept === 0 && !(await getMeetingById(meetingId))) throw new Error("the meeting row is gone");
    await deleteFullAudioFile(m, capture);

    // Re-read before writing: the pass ran for minutes. The consumed capture
    // leaves the meeting (its file is gone); the done stamp records that this
    // transcript is the full-pass version.
    const fresh = await getMeetingById(meetingId);
    if (!fresh) return; // deleted between the swap and now: nothing to write back
    const done: Meeting = {
      ...fresh,
      fullAudio: (fresh.fullAudio ?? []).filter((f) => f.id !== capture.id),
      retranscribe: stamp("done"),
    };
    await upsertMeeting(done);
    publishMeeting(done);
    await runCorrectionsAfterSwap(done);
    await settleNotes(meetingId);
  } catch (err) {
    if (swapped) {
      // The swap landed, so the stamp stays done and the pass is never re-run
      // (the capture is consumed). Only the notes are left to settle.
      console.error(
        `[retranscribe] step after the swap failed for meeting ${meetingId}:`,
        err instanceof Error ? err.message : err,
      );
      await settleNotes(meetingId).catch((e) =>
        console.error(`[retranscribe] could not settle notes for meeting ${meetingId}:`, e instanceof Error ? e.message : e),
      );
      return;
    }
    // A meeting deleted mid-pass is gone for good: stamping its stale copy
    // would resurrect the row, and there is no transcript left to run notes on.
    const fresh = await getMeetingById(meetingId);
    if (!fresh) return;
    const message = err instanceof Error ? err.message : "Re-transcription failed";
    const state = q();
    // Out of time is final: a second whole-job try would burn another deadline.
    if (!(err instanceof SttDeadlineError) && !state.retried.has(meetingId)) {
      state.retried.add(meetingId);
      state.pending.push(meetingId); // one in-process retry, back of the queue
      console.warn(`[retranscribe] pass failed for meeting ${meetingId} (${message}); one retry queued`);
      return;
    }
    console.error(`[retranscribe] pass failed for meeting ${meetingId}: ${message}`);
    const failed: Meeting = { ...fresh, retranscribe: stamp("failed", message) };
    await upsertMeeting(failed);
    publishMeeting(failed);
    // The live transcript stands, as it always did; the notes run on it.
    await settleNotes(meetingId);
  }
}

/** The notes are the job's last promise, whatever happened above: queue a run
 * on the transcript that now stands. When even that has nothing to work with,
 * the meeting's end is announced here: the same fallback the webhook uses. */
async function settleNotes(meetingId: string): Promise<void> {
  if (!(await enqueueEnhance(meetingId))) await announceMeetingEnded(meetingId);
}

/**
 * The local-LLM correction pass, at the one seam its module documents: after
 * the swap, so corrections anchor on the transcript that now stands, and
 * before the notes are queued, because corrections are local and cheap while
 * the enhance re-run is the heavy leg: the reader meets the corrected text
 * first. Feature off (no TRANSCRIBE_LLM_URL/MODEL): a return before anything
 * is read or stamped, so an install without them runs exactly the queue ARC-165
 * shipped. A failure never costs the meeting its notes: it is logged and
 * stamped on the meeting's re-transcribe state (`correctionsError`), and the
 * flow continues to `settleNotes` exactly as if the pass were off.
 */
async function runCorrectionsAfterSwap(m: Meeting): Promise<void> {
  if (!correctionLlmConfig()) return;
  let out: CorrectionPassResult;
  try {
    out = await runCorrectionPass(m.id);
  } catch (err) {
    await stampCorrectionsFailed(m, err instanceof Error ? err.message : "the correction pass failed");
    return;
  }
  if (out.ran) {
    console.log(
      `[retranscribe] correction pass for meeting ${m.id}: ${out.accepted ?? 0} accepted across ${out.windows} window(s)`,
    );
  } else if (out.reason === "llm_failed") {
    await stampCorrectionsFailed(m, "the correction model failed on every window");
  } else {
    console.log(`[retranscribe] correction pass skipped for meeting ${m.id} (${out.reason ?? "off"})`);
  }
}

/** Stamp a corrections failure on the meeting's re-transcribe state. The
 * transcript stands and the notes run regardless; only the corrections are
 * missing. Re-read first: the pass ran for a while, and the meeting may have
 * moved under us; only a `done` stamp is ours to annotate. */
async function stampCorrectionsFailed(m: Meeting, message: string): Promise<void> {
  console.error(`[retranscribe] correction pass failed for meeting ${m.id}: ${message}`);
  try {
    const fresh = await getMeetingById(m.id);
    if (!fresh || fresh.retranscribe?.state !== "done") return;
    const stamped: Meeting = {
      ...fresh,
      retranscribe: { state: "done", correctionsError: message.slice(0, 300), updatedAt: new Date().toISOString() },
    };
    await upsertMeeting(stamped);
    publishMeeting(stamped);
  } catch (err) {
    console.error(
      `[retranscribe] could not stamp the corrections failure for meeting ${m.id}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

/** The bot-service holding the capture: the shared resolver's rule (the
 * instance stamped on the entry, else the meeting's), so the transcribe call
 * and the delete can never drift from how the app serves the same file to a
 * browser. */
function captureOrigin(m: Meeting, capture: MeetingFullAudio): string | undefined {
  return recordingOrigin(m, capture) || undefined;
}

async function deleteFullAudioFile(m: Meeting, capture: MeetingFullAudio): Promise<void> {
  const origin = captureOrigin(m, capture);
  if (!origin || !m.botId) return;
  // Best-effort: a failed delete leaves the file to the meeting's delete or
  // the orphan sweep, which both know the capture by id (listMeetingBotRefs).
  const ok = await deleteRecordingFile(origin, recordingName(m.botId, capture)).catch(() => false);
  if (!ok) console.warn(`[retranscribe] capture ${capture.id} left on ${origin} for the orphan sweep`);
}

/** One attempt at a full decode can hold the server's deferred slot for many
 * minutes of audio; a refusal (503, the deferred queue full) is answered with
 * Retry-After, and the shared retry policy turns that into the wait. Six
 * attempts, each wait at most five minutes: about a quarter hour of patience
 * before the pass gives up and leaves the live transcript standing. */
export const STT_RETRY = {
  baseMs: 15_000,
  capMs: 5 * 60_000,
  jitter: 0.2,
  honourRetryAfter: true,
  maxAttempts: 6,
} as const;

/** Bounds one attempt, waiting in the deferred queue included. */
const STT_ATTEMPT_TIMEOUT_MS = 45 * 60_000;

/** One overall deadline for the whole full-audio transcription, every attempt
 * and wait included. Past it the pass gives up and the live transcript and its
 * notes stand; the job is not retried. */
export const STT_OVERALL_DEADLINE_MS = 30 * 60_000;

class SttDeadlineError extends Error {
  constructor() {
    super("the transcription server did not finish in time; the live transcript stands");
    this.name = "SttDeadlineError";
  }
}

export interface FullSttResult {
  durationSec: number;
  segments: { start: number; end: number; text: string }[];
}

/**
 * Ask the bot-service holding the capture to run the pass (POST
 * `/recordings/<stem>/transcribe`, the same secret header as the recording
 * GET): it reads the file where it lies and posts it to the stt server with
 * its own client, so this side builds no transcription form and no audio
 * crosses the network twice. The endpoint answers the stt server's admission
 * on its status line: a 503 carries Retry-After, and the policy below waits
 * on it exactly as it did when this pass posted the audio itself.
 */
async function transcribeFullAudio(m: Meeting, capture: MeetingFullAudio): Promise<FullSttResult> {
  const origin = captureOrigin(m, capture);
  if (!origin || !m.botId) throw new Error("no bot-service holds the call's full recording");
  const secret = botServiceSecret();
  const url = `${origin}/recordings/${recordingName(m.botId, capture)}/transcribe`;
  let lastError = "the transcription server stayed busy";
  const deadline = Date.now() + STT_OVERALL_DEADLINE_MS;
  for (let attempt = 1; attempt <= STT_RETRY.maxAttempts; attempt++) {
    const left = deadline - Date.now();
    if (left <= 0) throw new SttDeadlineError();
    let resp: LongPostAnswer | null;
    try {
      // Not fetch: the endpoint answers only when the whole call is decoded,
      // and fetch drops a request with no response headers at 300 seconds.
      resp = await postAndWait(url, secret ? { "X-Bot-Secret": secret } : {}, Math.min(STT_ATTEMPT_TIMEOUT_MS, left));
    } catch (err) {
      // A timeout is this attempt failing, not the pass: one more try, on the
      // policy's clock, unless the attempts are gone.
      resp = null;
      lastError = `the bot-service running the pass did not answer (${err instanceof Error ? err.message : "error"})`;
    }
    if (!resp) {
      if (attempt === STT_RETRY.maxAttempts) break;
      await sleep(Math.min(retryDelayMs(STT_RETRY, attempt), Math.max(0, deadline - Date.now())));
      continue;
    }
    if (resp.status >= 200 && resp.status < 300) {
      return parseSttResult(resp.body as { duration?: unknown; segments?: unknown } | null);
    }
    if (resp.status !== 503) {
      throw new Error(`the transcription pass was refused (${resp.status})`);
    }
    const retryAfter = Number(resp.retryAfter) * 1000;
    lastError = "the transcription server was busy with live transcription";
    if (attempt === STT_RETRY.maxAttempts) break;
    await sleep(
      Math.min(
        retryDelayMs(STT_RETRY, attempt, { retryAfterMs: Number.isFinite(retryAfter) ? retryAfter : 0 }),
        Math.max(0, deadline - Date.now()),
      ),
    );
  }
  if (Date.now() >= deadline) throw new SttDeadlineError();
  throw new Error(lastError);
}

/** The server's verbose_json segments, coerced defensively: numbers in
 * seconds, non-empty text, nothing else trusted. */
export function parseSttResult(body: { duration?: unknown; segments?: unknown } | null): FullSttResult {
  const durationSec = typeof body?.duration === "number" && Number.isFinite(body.duration) ? body.duration : 0;
  const raw = Array.isArray(body?.segments) ? body.segments : [];
  const segments: FullSttResult["segments"] = [];
  for (const piece of raw) {
    if (!piece || typeof piece !== "object") continue;
    const p = piece as { start?: unknown; end?: unknown; text?: unknown };
    const start = typeof p.start === "number" && Number.isFinite(p.start) ? p.start : -1;
    const end = typeof p.end === "number" && Number.isFinite(p.end) ? p.end : -1;
    const text = typeof p.text === "string" ? p.text.trim() : "";
    if (start < 0 || end < start || !text) continue;
    segments.push({ start, end, text });
  }
  return { durationSec, segments };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

/** The live transcript, oldest first, every page. It is the speaker timeline
 * the new words are attributed from AND the baseline the validation compares
 * against, so it is read whole. */
async function readTranscriptTimeline(meetingId: string): Promise<TranscriptSegment[]> {
  const out: TranscriptSegment[] = [];
  let cursor = 0;
  for (;;) {
    const page = await listTranscriptAfter(meetingId, cursor, 500);
    out.push(...page.segments);
    if (page.segments.length < 500 || page.lastSeq <= cursor) break;
    cursor = page.lastSeq;
  }
  return out;
}

/**
 * Re-enqueue every pass a previous process left queued or running. Called once
 * from instrumentation.ts on server start, beside the enhance queue's own
 * recovery; a stamp of `failed` is terminal and is not picked up.
 */
export async function recoverPendingRetranscriptions(): Promise<void> {
  try {
    const ids = await listPendingRetranscribeIds();
    if (ids.length === 0) return;
    console.log(`[retranscribe] recovering ${ids.length} interrupted pass(es)`);
    const state = q();
    for (const id of ids) {
      if (state.running !== id && !state.pending.includes(id)) state.pending.push(id);
    }
    void pump();
  } catch (err) {
    console.error("[retranscribe] recovery scan failed:", err instanceof Error ? err.message : err);
  }
}
