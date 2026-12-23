import "server-only";
import { retryDelayMs } from "@codefox/shared/jobs/retry.ts";
import {
  getMeetingById,
  listKeptAudioIds,
  listPendingRetranscribeIds,
  listTranscriptAfter,
  swapTranscriptSegments,
  upsertMeeting,
} from "./db";
import { arabicEnabled } from "./arabic";
import { ARABIC_AUDIO_KEEP_MS, canRedoInArabic } from "./arabic-core";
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
 * The bot-service transcribes its own whole-call audio, so the audio never leaves the box that recorded it.
 * The result is checked and swapped in as one step, then the correction pass runs, then the notes. On any
 * failure the live transcript stays and the notes run on it. One job at a time, one retry, and the meeting row
 * is the queue, as in lib/enhance-queue.ts.
 */

function stamp(state: RetranscribeState["state"], language?: "ar", error?: string): RetranscribeState {
  return { state, ...(language ? { language } : {}), ...(error ? { error } : {}), updatedAt: new Date().toISOString() };
}

interface QueueState {
  pending: string[];
  running: string | null;
  retried: Set<string>;
}

// globalThis, so hot reload and duplicated route bundles share one queue.
const globalForRetranscribe = globalThis as unknown as { __retranscribeQueue?: QueueState };
function q(): QueueState {
  return (globalForRetranscribe.__retranscribeQueue ??= { pending: [], running: null, retried: new Set() });
}

function publishMeeting(m: Meeting): void {
  if (m.orgId) publish(m.orgId, { topic: "meeting", id: m.id });
}

/**
 * With nothing to run this is `enqueueEnhance(meetingId)`. Null when nothing was queued: no notes are coming,
 * and the caller may announce the end.
 */
export async function enqueueRetranscribe(meetingId: string): Promise<Meeting | null> {
  const m = await getMeetingById(meetingId);
  if (!m) return null;
  if (decideRetranscribe(m) !== "run") return enqueueEnhance(meetingId);

  const state = q();
  if (state.running === meetingId || state.pending.includes(meetingId)) return m;
  state.retried.delete(meetingId);
  const next: Meeting = { ...m, retranscribe: stamp("queued") };
  await upsertMeeting(next);
  publishMeeting(next);
  state.pending.push(meetingId);
  void pump();
  return next;
}

/**
 * From the audio kept for a day. The caller has checked who is asking. Null when there is no audio or a pass
 * is in flight.
 */
export async function enqueueArabicPass(meetingId: string): Promise<Meeting | null> {
  const m = await getMeetingById(meetingId);
  if (!m || !arabicEnabled() || !canRedoInArabic(m)) return null;
  const state = q();
  if (state.running === meetingId || state.pending.includes(meetingId)) return null;
  state.retried.delete(meetingId);
  const next: Meeting = { ...m, retranscribe: stamp("queued", "ar") };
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
  const language = m.retranscribe?.language;
  const running: Meeting = { ...m, retranscribe: stamp("running", language) };
  await upsertMeeting(running);
  publishMeeting(running);

  // Once the swap has landed, a later throw must never queue the pass again or stamp it failed.
  let swapped = false;
  try {
    // The meeting may have been edited since it was queued.
    const capture = (m.fullAudio ?? [])[0];
    if (!capture) throw new Error("the call's full recording is gone");

    const stt = await transcribeFullAudio(m, capture, language);
    // Read as late as possible: the bot's last lines can land after the pass was queued.
    const timeline = await readTranscriptTimeline(meetingId);
    const skewSec = (capture.captureSkewMs ?? 0) / 1000;
    const segments = attributeFullTranscript(timeline, stt.segments, skewSec);
    const liveChars = timeline.reduce((n, s) => n + s.text.length, 0);
    const verdict = validateFullTranscript(segments, stt.durationSec, liveChars);
    if (!verdict.ok) throw new Error(verdict.reason);

    // The point of no return. 0 means the meeting was deleted under the pass, or every new line sits inside a
    // redacted span; whether the meeting still exists tells the two apart.
    const kept = await swapTranscriptSegments(meetingId, segments);
    swapped = true;
    if (kept === 0 && !(await getMeetingById(meetingId))) throw new Error("the meeting row is gone");
    // With Arabic on, the sweep below removes it a day later instead.
    const keep = arabicEnabled();
    if (!keep) await deleteFullAudioFile(m, capture);

    // Read again: the pass ran for minutes. The used capture leaves the meeting, because its file is gone.
    const fresh = await getMeetingById(meetingId);
    if (!fresh) return; // Deleted since the swap: nothing to write back.
    const done: Meeting = {
      ...fresh,
      ...(keep ? {} : { fullAudio: (fresh.fullAudio ?? []).filter((f) => f.id !== capture.id) }),
      retranscribe: stamp("done", language),
    };
    await upsertMeeting(done);
    publishMeeting(done);
    await runCorrectionsAfterSwap(done);
    await settleNotes(meetingId);
  } catch (err) {
    if (swapped) {
      // The swap landed, so the stamp stays done and the pass never runs again. Only the notes are left.
      console.error(
        `[retranscribe] step after the swap failed for meeting ${meetingId}:`,
        err instanceof Error ? err.message : err,
      );
      await settleNotes(meetingId).catch((e) =>
        console.error(`[retranscribe] could not settle notes for meeting ${meetingId}:`, e instanceof Error ? e.message : e),
      );
      return;
    }
    // Stamping a deleted meeting's stale copy would bring the row back.
    const fresh = await getMeetingById(meetingId);
    if (!fresh) return;
    const message = err instanceof Error ? err.message : "Re-transcription failed";
    const state = q();
    // Out of time is final: a second try would burn another deadline.
    if (!(err instanceof SttDeadlineError) && !state.retried.has(meetingId)) {
      state.retried.add(meetingId);
      state.pending.push(meetingId); // One retry, at the back of the queue.
      console.warn(`[retranscribe] pass failed for meeting ${meetingId} (${message}); one retry queued`);
      return;
    }
    console.error(`[retranscribe] pass failed for meeting ${meetingId}: ${message}`);
    const failed: Meeting = { ...fresh, retranscribe: stamp("failed", language, message) };
    await upsertMeeting(failed);
    publishMeeting(failed);
    // The live transcript stands and the notes run on it. After a failed Arabic pass both are as they were.
    if (!language) await settleNotes(meetingId);
  }
}

/** With nothing to write notes from, the meeting's end is announced here, as the webhook does. */
async function settleNotes(meetingId: string): Promise<void> {
  if (!(await enqueueEnhance(meetingId))) await announceMeetingEnded(meetingId);
}

/**
 * After the swap, so corrections anchor on the transcript that stands, and before the notes. A failure never
 * costs the meeting its notes: it is logged and stamped (`correctionsError`).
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

/** Read again first, and only a `done` stamp is annotated. */
async function stampCorrectionsFailed(m: Meeting, message: string): Promise<void> {
  console.error(`[retranscribe] correction pass failed for meeting ${m.id}: ${message}`);
  try {
    const fresh = await getMeetingById(m.id);
    if (!fresh || fresh.retranscribe?.state !== "done") return;
    const stamped: Meeting = {
      ...fresh,
      retranscribe: { ...stamp("done", fresh.retranscribe.language), correctionsError: message.slice(0, 300) },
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

/** The same resolver as for playing the file: the instance stamped on the entry, else the meeting's. */
function captureOrigin(m: Meeting, capture: MeetingFullAudio): string | undefined {
  return recordingOrigin(m, capture) || undefined;
}

async function deleteFullAudioFile(m: Meeting, capture: MeetingFullAudio): Promise<void> {
  const origin = captureOrigin(m, capture);
  if (!origin || !m.botId) return;
  // Best effort: the meeting's delete or the orphan sweep still knows the file.
  const ok = await deleteRecordingFile(origin, recordingName(m.botId, capture)).catch(() => false);
  if (!ok) console.warn(`[retranscribe] capture ${capture.id} left on ${origin} for the orphan sweep`);
}

/**
 * A full queue answers 503 with Retry-After. Six attempts, each wait at most five minutes, then the live
 * transcript stands.
 */
export const STT_RETRY = {
  baseMs: 15_000,
  capMs: 5 * 60_000,
  jitter: 0.2,
  honourRetryAfter: true,
  maxAttempts: 6,
} as const;

/** For one attempt, waiting in the queue included. */
const STT_ATTEMPT_TIMEOUT_MS = 45 * 60_000;

/** Every attempt and wait included. Past it the pass gives up and is not tried again. */
export const STT_OVERALL_DEADLINE_MS = 30 * 60_000;
/** Arabic decodes more slowly, and somebody asked for it and is waiting. */
const ARABIC_DEADLINE_MS = 2 * 60 * 60_000;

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

/** The bot-service reads the file where it lies, so no audio crosses the network. A 503 carries Retry-After. */
async function transcribeFullAudio(m: Meeting, capture: MeetingFullAudio, language?: "ar"): Promise<FullSttResult> {
  const origin = captureOrigin(m, capture);
  if (!origin || !m.botId) throw new Error("no bot-service holds the call's full recording");
  const secret = botServiceSecret();
  const url = `${origin}/recordings/${recordingName(m.botId, capture)}/transcribe${language ? `?language=${language}` : ""}`;
  let lastError = "the transcription server stayed busy";
  const deadline = Date.now() + (language ? ARABIC_DEADLINE_MS : STT_OVERALL_DEADLINE_MS);
  const attemptMs = language ? ARABIC_DEADLINE_MS : STT_ATTEMPT_TIMEOUT_MS;
  for (let attempt = 1; attempt <= STT_RETRY.maxAttempts; attempt++) {
    const left = deadline - Date.now();
    if (left <= 0) throw new SttDeadlineError();
    let resp: LongPostAnswer | null;
    try {
      // Not fetch: it drops a request with no response headers at 300 seconds, and this answers only when the whole
      // call is decoded.
      resp = await postAndWait(url, secret ? { "X-Bot-Secret": secret } : {}, Math.min(attemptMs, left));
    } catch (err) {
      // A timeout is this attempt failing, not the pass.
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

/** Numbers in seconds, non-empty text, nothing else trusted. */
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

/** Oldest first, every page: it is both the speaker timeline and what the new transcript is checked against. */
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

/** Called once at server start. `failed` is final. */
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

/** A day after the transcript was written, or at once when the setting has been turned off since. */
export async function sweepKeptAudio(now = Date.now()): Promise<void> {
  const before = new Date(arabicEnabled() ? now - ARABIC_AUDIO_KEEP_MS : now).toISOString();
  for (const id of await listKeptAudioIds(before)) {
    const m = await getMeetingById(id);
    if (!m || m.retranscribe?.state !== "done") continue;
    for (const capture of m.fullAudio ?? []) await deleteFullAudioFile(m, capture);
    const fresh = await getMeetingById(id);
    if (!fresh || fresh.retranscribe?.state !== "done") continue;
    const next: Meeting = { ...fresh, fullAudio: [] };
    await upsertMeeting(next);
    publishMeeting(next);
  }
}
