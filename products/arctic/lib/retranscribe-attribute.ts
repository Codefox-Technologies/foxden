import { TRANSCRIPT_CHUNK_SEC } from "./transcript-turns";
import type { Meeting, TranscriptSegment } from "./types";

/**
 * The live transcript is the speaker timeline: a new piece belongs to whoever spoke the most while it was on
 * the air. Pure: no DB, no network.
 */

export interface SpeakerSpan {
  t: number;
  tEnd?: number;
  speaker: string;
  speakerId?: string;
}

export interface PieceAttribution {
  speaker: string;
  speakerId?: string;
}

/** Measured, or else one live chunk's length, as the transcript readers estimate it. */
export function spanEndOf(seg: SpeakerSpan): number {
  return seg.tEnd ?? seg.t + TRANSCRIPT_CHUNK_SEC;
}

function overlapSec(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

/**
 * Over [start, end). Identity is the speaker id when there is one, else the label; a tie goes to the earlier
 * span. Null when the timeline never covers the window.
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

const round1 = (n: number): number => Math.round(n * 10) / 10;

/** Live ids are `bot_x:c12` or `seg_hex`, so `r<i>` can never collide with one. */
export function retranscribedSegmentId(index: number): string {
  return `r${index}`;
}

/**
 * A piece the timeline never covers reads as "Speaker": never invent a name. `skewSec` is how much later than
 * the live clock the full file started.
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

/** Characters; the same bar as for the notes. */
const MIN_CHARS = 200;
/** Speech in under a tenth of the recording means only a fragment was decoded. */
const MIN_COVERAGE = 0.1;
/** Guards against a file that decoded only its head. Lenient, because invented live text raises the bar. */
const MIN_LIVE_SHARE = 0.25;
/** A rounding grace past the audio's end. */
const MAX_OVERHANG_SEC = 5;

export type FullTranscriptVerdict =
  | { ok: true }
  | { ok: false; reason: string };

/** `audioSec` is the recording's length as the speech-to-text server measured it. */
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
 * "run" only with exactly one full capture and no pass in flight: a rejoined meeting has one per bot, on
 * clocks that cannot be merged honestly. Any other answer means "go straight to the notes".
 */
export function decideRetranscribe(m: Pick<Meeting, "retranscribe" | "fullAudio" | "botId">): "run" | "ensure-notes" {
  const state = m.retranscribe?.state;
  if (state === "queued" || state === "running" || state === "done") return "ensure-notes";
  const captures = m.fullAudio ?? [];
  return captures.length === 1 && !!m.botId ? "run" : "ensure-notes";
}
