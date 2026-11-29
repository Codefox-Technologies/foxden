import { TRANSCRIPT_CHUNK_SEC } from "./transcript-turns";
import type { Meeting, TranscriptSegment } from "./types";

/**
 * Pure half of the post-meeting re-transcribe pass (ARC-165): who said the new
 * words, whether the new transcript may replace the live one, and whether a
 * meeting has anything for the pass to do. No DB, no network: the queue
 * (lib/retranscribe-queue.ts) and the tests own the rest.
 *
 * The speaker timeline IS the live transcript: each live segment covers [t,
 * tEnd] (tEnd estimated at the live chunk cadence when the backend did not
 * time it). A re-transcribed piece belongs to whoever spoke the most while it
 * was on the air: the app-side mirror of the bot's windowed attribution, run
 * after the fact against a timeline that is final instead of live.
 */

/** A live segment as the timeline reader sees it: a span and a speaker. */
export interface SpeakerSpan {
  t: number;
  tEnd?: number;
  speaker: string;
  speakerId?: string;
}

/** Where a re-transcribed piece's speaker comes from, for tests and logs. */
export interface PieceAttribution {
  speaker: string;
  speakerId?: string;
}

/** A live span's end: measured when the backend timed it, otherwise one live
 * chunk's cadence: the same estimate the transcript readers apply. */
export function spanEndOf(seg: SpeakerSpan): number {
  return seg.tEnd ?? seg.t + TRANSCRIPT_CHUNK_SEC;
}

/** Seconds two spans overlap for; never negative. */
function overlapSec(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

/**
 * Who dominated [start, end) on the live timeline: the speaker whose covered
 * time inside the window is longest. Speaker ids are the identity when the
 * capture lane supplied one (a CSRC), the display label otherwise; a tie goes
 * to the earlier span. Null when the timeline never covers the window.
 */
export function dominantSpeaker(
  timeline: readonly SpeakerSpan[],
  start: number,
  end: number,
): PieceAttribution | null {
  const totals = new Map<string, { seconds: number; attribution: PieceAttribution }>();
  for (const seg of timeline) {
    const seconds = overlapSec(start, end, seg.t, spanEndOf(seg));
    if (seconds <= 0) continue;
    const key = seg.speakerId ?? seg.speaker;
    const hit = totals.get(key);
    if (hit) hit.seconds += seconds;
    else totals.set(key, { seconds, attribution: seg.speakerId ? { speaker: seg.speaker, speakerId: seg.speakerId } : { speaker: seg.speaker } });
  }
  let best: { seconds: number; attribution: PieceAttribution } | null = null;
  for (const hit of totals.values()) {
    if (!best || hit.seconds > best.seconds) best = hit;
  }
  return best?.attribution ?? null;
}

/** Tenth-of-a-second precision, the same rounding the live path ships. */
const round1 = (n: number): number => Math.round(n * 10) / 10;

/** The id namespace of a swapped-in generation. Live ids are bot-prefixed
 * (`bot_x:c12`) or app-minted (`seg_hex`), so `r<i>` can never collide with a
 * survivor, and ids are the dedupe key, so the new generation must not. */
export function retranscribedSegmentId(index: number): string {
  return `r${index}`;
}

/**
 * One pass's pieces, as transcript segments on the live timeline. Each piece
 * carries the dominant covering speaker; a piece the timeline never covers
 * (before the first live line, in a stretch the live path dropped) reads as
 * "Speaker" rather than inventing a name. Empty pieces are dropped; times are
 * shifted by `skewSec` (how much later than the live chunk clock the full file
 * started) before the timeline is queried, so the windows line up.
 */
export function attributeFullTranscript(
  timeline: readonly SpeakerSpan[],
  pieces: readonly { start: number; end: number; text: string }[],
  skewSec = 0,
): TranscriptSegment[] {
  const out: TranscriptSegment[] = [];
  for (const piece of pieces) {
    const text = piece.text.trim();
    if (!text) continue;
    const t = round1(piece.start + skewSec);
    const tEnd = round1(Math.max(piece.end + skewSec, t));
    const attribution = dominantSpeaker(timeline, t, tEnd);
    out.push({
      id: retranscribedSegmentId(out.length),
      t,
      tEnd,
      ...(attribution?.speakerId ? { speakerId: attribution.speakerId } : {}),
      speaker: attribution?.speaker || "Speaker",
      text,
    });
  }
  return out;
}

/** Non-trivial floor for a replacement transcript, in characters: the same
 * bar a live transcript must clear before the notes run on it. */
const MIN_CHARS = 200;
/** A replacement must fill at least this share of the audio with speech. Real
 * meetings are talk-dense (the live path's own health counters treat far less
 * as silence); a pass that heard speech in under a tenth of the recording did
 * not transcribe the meeting, it decoded a fragment of it. */
const MIN_COVERAGE = 0.1;
/** And it must not come back a small fraction of what the live path heard:
 * the gross-loss guard for a file that decoded only its head. Hallucinated
 * live text inflates the bar, so the guard is lenient on purpose. */
const MIN_LIVE_SHARE = 0.25;
/** Segments may run past the audio's end by a rounding grace, never further. */
const MAX_OVERHANG_SEC = 5;

export type FullTranscriptVerdict =
  | { ok: true }
  | { ok: false; reason: string };

/**
 * May this re-transcribed set replace the live transcript? Checks shape (no
 * empty lines), that there is enough of it, that its speech spans enough of
 * the recording, that it does not run past the recording and, when a live
 * transcript exists, that the pass did not lose most of what was already
 * heard. `audioSec` is the recording's own duration, as the STT server
 * measured it.
 */
export function validateFullTranscript(
  segments: readonly TranscriptSegment[],
  audioSec: number,
  liveChars: number,
): FullTranscriptVerdict {
  if (audioSec <= 0) return { ok: false, reason: "the recording reported no duration" };
  if (segments.length === 0) return { ok: false, reason: "the re-transcribed audio contained no speech" };
  const chars = segments.reduce((n, s) => n + s.text.trim().length, 0);
  if (chars < MIN_CHARS) {
    return { ok: false, reason: `the re-transcribed audio held only ${chars} characters of speech` };
  }
  const coverage = segments.reduce(
    (n, s) => n + overlapSec(s.t, s.tEnd ?? s.t, 0, audioSec),
    0,
  );
  if (coverage < MIN_COVERAGE * audioSec) {
    return {
      ok: false,
      reason: `the re-transcribed audio covered ${Math.round((coverage / audioSec) * 100)}% of the recording`,
    };
  }
  const overhang = Math.max(0, ...segments.map((s) => (s.tEnd ?? s.t) - audioSec));
  if (overhang > MAX_OVERHANG_SEC) {
    return { ok: false, reason: "the re-transcription ran past the end of the recording" };
  }
  if (liveChars >= MIN_CHARS && chars < MIN_LIVE_SHARE * liveChars) {
    return {
      ok: false,
      reason: `the re-transcription held a fraction of what the live transcript heard (${chars} of ${liveChars} characters)`,
    };
  }
  return { ok: true };
}

/**
 * Does this meeting have anything for the pass to do, and is it not already
 * doing it? "run" when exactly one full capture exists (a rejoin's meeting has
 * one per bot, on independent clocks that cannot be merged honestly) and no
 * pass is queued or running; any other answer means "go straight to the
 * notes", which is what meetings without a capture have always done.
 */
export function decideRetranscribe(m: Pick<Meeting, "retranscribe" | "fullAudio" | "botId">): "run" | "ensure-notes" {
  const state = m.retranscribe?.state;
  if (state === "queued" || state === "running" || state === "done") return "ensure-notes";
  const captures = m.fullAudio ?? [];
  return captures.length === 1 && !!m.botId ? "run" : "ensure-notes";
}
