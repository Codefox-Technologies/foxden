import type { TranscriptSegment, TranscriptSource } from "./types";
import {
  isGenericSpeakerLabel,
  resolveSpeakerId,
  speakerIndex,
  transcriptSpeakerKey,
  type SpeakerIndex,
} from "./speakers";

/**
 * Turn model for the transcript.
 *
 * The bot posts a segment per live-audio unit: a 26 to 29 s stretch that ends
 * on a pause (bot-service worker/chunker.ts), split further when the speaker
 * timeline changes inside a unit. Rendered one-row-per-segment that reads as
 * an ASR log: the same name and timestamp repeated every few seconds. Folding
 * consecutive segments from one speaker into a turn is what turns it back
 * into a conversation.
 *
 * Pure. No React, no DOM, no I/O.
 */

/** A segment's source; a row from before sources were recorded is Arctic's speech to text. */
export function sourceOf(segment: Pick<TranscriptSegment, "source">): TranscriptSource {
  return segment.source ?? "stt_mixed";
}

/**
 * How each source reads on a turn: a short label and what it means. Both
 * speech-to-text sources read "Transcribed"; the title says which audio.
 */
export const TRANSCRIPT_SOURCE_COPY: Record<TranscriptSource, { label: string; title: string; captions: boolean }> = {
  meet_captions: {
    label: "Meet captions",
    title: "Google Meet's own live captions of these words",
    captions: true,
  },
  stt_mixed: {
    label: "Transcribed",
    title: "Transcribed by Arctic from the call's audio",
    captions: false,
  },
  stt_speaker: {
    label: "Transcribed",
    title: "Transcribed by Arctic from this person's own audio",
    captions: false,
  },
};

/**
 * The widest a live unit can be: the chunker's hard cap (29 s, just under the
 * STT server's 30 s one-pass limit). There is no cadence to assume any more,
 * so this is only the fallback for reasoning about a segment whose own end is
 * unknown, and the default `gapDividerSec` scale.
 */
export const TRANSCRIPT_CHUNK_SEC = 29;

/**
 * Silence that ends a turn even when the same person resumes. Half a minute
 * of nothing is not a pause inside a sentence: somebody who comes back
 * after that is starting again, not continuing.
 */
const DEFAULT_TURN_MAX_GAP_SEC = 30;

/**
 * A segment's end, for reasoning about the gap to the next segment: the
 * measured `tEnd` where one exists, since units are cut at pauses and a
 * measured end is the real end of the speech rather than a clock artifact.
 * Otherwise the conservative fallback of one widest-unit past the start,
 * which deliberately over-estimates (units average well under the cap):
 * under-estimating invents a gap that is not there, and a false "bot
 * rejoined" divider is worse than a missed one.
 */
function estimatedEnd(segment: TranscriptSegment, chunkSec: number): number {
  return segment.tEnd ?? segment.t + chunkSec;
}

/**
 * Two people talking over each other, by measurement: the next turn starts
 * this far before the previous one's MEASURED end. Wider than the lane's
 * boundary slack, so word-clock jitter at a clean handover is not an overlap.
 */
const OVERLAP_MIN_SEC = 0.3;

export interface TranscriptTurn {
  /**
   * Stable across appends and derived from the first segment's id — never an
   * array index. Safe as a React key and as a deep-link anchor.
   */
  id: string;
  /** Speaker identity key: rename target and colour key (see `transcriptSpeakerKey`). */
  key: string;
  /** Best raw label among the turn's segments — the first non-generic one. */
  speaker: string;
  /** Opaque identity when one is knowable, including via label fallback. */
  speakerId?: string;
  /** Start of the first segment, in seconds from the start of the meeting. */
  tStart: number;
  /**
   * End of the turn. Measured when any of its segments carries `tEnd` (the
   * latest one wins, and it may run past the next turn's start — that is an
   * overlap). Otherwise estimated: one widest-unit past the last segment's
   * start, clamped so it never runs past the next turn's start.
   */
  tEnd: number;
  /**
   * True when this turn began while the previous turn was still going, by
   * measurement (both the previous end and this start are real). The UI marks
   * it; nothing is reordered — array order is still the conversation.
   */
  overlapsPrevious?: boolean;
  /** Every original segment, in transcript order. Nothing is dropped or merged. */
  segments: TranscriptSegment[];
  /**
   * Where the turn's words came from: each distinct source among its
   * segments, in order of first appearance. A segment with no recorded source
   * predates sources and came from Arctic's speech to text (`stt_mixed`).
   */
  sources: TranscriptSource[];
  /**
   * Seconds of dead air before this turn, set only when the hole is
   * conspicuous (> `gapDividerSec`). The UI renders a divider so a real hole —
   * the bot dropping and rejoining — is visible rather than silently stitched.
   */
  gapBefore?: number;
}

export interface GroupIntoTurnsOptions {
  /** Silence (segment end -> next start) that breaks a same-speaker turn. Default 30s. */
  maxGapSec?: number;
  /** Silence that earns a visible divider. Default two widest-units (58s). */
  gapDividerSec?: number;
  /** Fallback unit width for segments with no measured end. Default 29s
   * (TRANSCRIPT_CHUNK_SEC), only override for a differently-configured bot. */
  chunkSec?: number;
  /** Prebuilt index; defaults to the memoized one for this transcript. */
  index?: SpeakerIndex;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Fold consecutive same-speaker segments into turns.
 *
 * Array order is authoritative: segments are never reordered, so an
 * out-of-order `t` produces odd timings but never a scrambled conversation, and
 * appending a segment can only extend the last turn or add a new one. Earlier
 * turns keep their `id` and their segments across an append.
 */
export function groupIntoTurns(
  transcript: readonly TranscriptSegment[],
  opts: GroupIntoTurnsOptions = {}
): TranscriptTurn[] {
  if (transcript.length === 0) return [];

  const chunkSec = opts.chunkSec ?? TRANSCRIPT_CHUNK_SEC;
  const maxGapSec = opts.maxGapSec ?? DEFAULT_TURN_MAX_GAP_SEC;
  const gapDividerSec = opts.gapDividerSec ?? 2 * chunkSec;
  const index = opts.index ?? speakerIndex(transcript);

  const turns: TranscriptTurn[] = [];
  /** Largest `t` per turn — normally its last segment's, but `t` can arrive out of order. */
  const maxT: number[] = [];
  /** Largest measured `tEnd` per turn; -Infinity when no segment measured one. */
  const measuredEnd: number[] = [];
  /** Duplicate segment ids must still yield distinct turn ids, prefix-stably. */
  const idUses = new Map<string, number>();
  let previous: TranscriptSegment | null = null;

  for (const segment of transcript) {
    const key = transcriptSpeakerKey(segment, index);
    const current = turns[turns.length - 1];
    const gap = previous
      ? segment.t - estimatedEnd(previous, chunkSec)
      : 0;
    const startsTurn = !current || current.key !== key || gap > maxGapSec;

    if (startsTurn) {
      const uses = (idUses.get(segment.id) ?? 0) + 1;
      idUses.set(segment.id, uses);
      turns.push({
        id: uses === 1 ? `turn-${segment.id}` : `turn-${segment.id}~${uses}`,
        key,
        speaker: segment.speaker,
        speakerId: resolveSpeakerId(segment, index),
        tStart: segment.t,
        tEnd: segment.t,
        segments: [segment],
        sources: [],
      });
      maxT.push(segment.t);
      measuredEnd.push(segment.tEnd ?? Number.NEGATIVE_INFINITY);
    } else {
      const last = turns.length - 1;
      current.segments.push(segment);
      if (segment.t < current.tStart) current.tStart = segment.t;
      if (segment.t > maxT[last]) maxT[last] = segment.t;
      if (segment.tEnd != null && segment.tEnd > measuredEnd[last]) measuredEnd[last] = segment.tEnd;
      if (isGenericSpeakerLabel(current.speaker)) {
        current.speaker = segment.speaker;
      }
    }
    previous = segment;
  }

  /** The estimate: never past the next turn's start, never before the turn's own last segment. */
  const estimated = (i: number): number => {
    const nextStart = turns[i + 1]?.tStart ?? Number.POSITIVE_INFINITY;
    return round1(Math.max(maxT[i], Math.min(maxT[i] + chunkSec, nextStart)));
  };

  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    const measured = measuredEnd[i] > Number.NEGATIVE_INFINITY;
    turn.tEnd = measured ? round1(Math.max(maxT[i], measuredEnd[i])) : estimated(i);
    if (i > 0) {
      // Dividers measure against the ESTIMATE on purpose — see estimatedEnd.
      const gap = round1(turn.tStart - estimated(i - 1));
      if (gap > gapDividerSec) turn.gapBefore = gap;
      const previousMeasured = measuredEnd[i - 1] > Number.NEGATIVE_INFINITY;
      if (previousMeasured && turns[i - 1].tEnd - turn.tStart >= OVERLAP_MIN_SEC) {
        turn.overlapsPrevious = true;
      }
    }
  }

  for (const turn of turns) {
    turn.sources = [...new Set(turn.segments.map(sourceOf))];
  }

  return turns;
}

/**
 * A moment a link points at: `#t=<turnId>`, what the copy-link button writes
 * (stable across appends), or `#at=<seconds>`, a time from the start of the
 * recording, which is how a receiver of the CRM push holds a moment (segment
 * starts in seconds, beside the meeting's link). `null` for any other fragment.
 */
export type TranscriptMoment = { kind: "turn"; turnId: string } | { kind: "at"; seconds: number };

export function parseTranscriptMoment(hash: string): TranscriptMoment | null {
  if (hash.startsWith("#t=")) {
    const turnId = hash.slice(3);
    return turnId ? { kind: "turn", turnId } : null;
  }
  if (hash.startsWith("#at=")) {
    const raw = hash.slice(4);
    // Plain non-negative seconds only: no sign, exponent or hex for Number() to accept.
    if (!/^\d+(\.\d+)?$/.test(raw)) return null;
    const seconds = Number(raw);
    return Number.isFinite(seconds) ? { kind: "at", seconds } : null;
  }
  return null;
}

/**
 * The turn a time falls in: the last turn, in transcript order, that started
 * at or before `seconds`, or the first turn when the time is before them all.
 * Array order is authoritative here as in `groupIntoTurns`, so an
 * out-of-order start cannot reorder the conversation under a link.
 * `null` only when there are no turns.
 *
 * A whole number names that whole second: a receiver links a line by its
 * start cut to the second (AcmeCRM writes `#at=12` for a line at 12.7),
 * so a turn that starts within the second counts as started, or every link to
 * a turn's first line would land on the turn before it.
 */
export function turnAtTime<T extends Pick<TranscriptTurn, "tStart">>(turns: readonly T[], seconds: number): T | null {
  if (turns.length === 0) return null;
  const started = Number.isInteger(seconds) ? (t: number) => t < seconds + 1 : (t: number) => t <= seconds;
  let found = turns[0];
  for (const turn of turns) {
    if (started(turn.tStart)) found = turn;
  }
  return found;
}
