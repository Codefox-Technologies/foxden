import type { TranscriptSegment, TranscriptSource } from "./types";
import {
  isGenericSpeakerLabel,
  resolveSpeakerId,
  speakerIndex,
  transcriptSpeakerKey,
  type SpeakerIndex,
} from "./speakers";

/** The bot posts one segment per stretch of audio; consecutive ones from one speaker fold into a turn. Pure. */

/** A row from before sources were recorded came from Arctic's speech to text. */
export function sourceOf(segment: Pick<TranscriptSegment, "source">): TranscriptSource {
  return segment.source ?? "stt_mixed";
}

/** Both speech-to-text sources read "Transcribed"; the title says which audio. */
export const TRANSCRIPT_SOURCE_COPY: Record<TranscriptSource, { label: string; title: string; captions: boolean }> = {
  meet_captions: {
    label: "Meet captions",
    title: "Google Meet's own live captions of these words",
    captions: true,
  },
  stt_mixed: {
    label: "Transcribed",
    title: "Transcribed from the call's audio",
    captions: false,
  },
  stt_speaker: {
    label: "Transcribed",
    title: "Transcribed from this person's own audio",
    captions: false,
  },
  stt_tab: {
    label: "Transcribed",
    title: "Transcribed from the meeting's browser tab",
    captions: false,
  },
};

/**
 * The chunker's hard cap, just under the speech-to-text server's 30 s limit. Only a fallback for a segment
 * whose end is unknown.
 */
export const TRANSCRIPT_CHUNK_SEC = 29;

/** Seconds of silence that end a turn even when the same person goes on. */
const DEFAULT_TURN_MAX_GAP_SEC = 30;

/**
 * The measured `tEnd`, else one widest unit past the start. Over-estimates on purpose: a false "bot rejoined"
 * divider is worse than a missed one.
 */
function estimatedEnd(segment: TranscriptSegment, chunkSec: number): number {
  return segment.tEnd ?? segment.t + chunkSec;
}

/**
 * The next turn starts this far before the previous one's measured end. Wide enough that a clean handover is
 * not an overlap.
 */
const OVERLAP_MIN_SEC = 0.3;

export interface TranscriptTurn {
  /**
   * From the first segment's id, never an index: a React key and a link anchor that stays the same as lines are
   * added.
   */
  id: string;
  /** See `transcriptSpeakerKey`. */
  key: string;
  speaker: string;
  speakerId?: string;
  /** Seconds from the start of the meeting. */
  tStart: number;
  /**
   * Measured when any segment has `tEnd` (the latest wins, and may run past the next turn's start: an overlap).
   * Otherwise estimated, never past the next turn's start.
   */
  tEnd: number;
  /** Only by measured times. Nothing is reordered. */
  overlapsPrevious?: boolean;
  segments: TranscriptSegment[];
  /** In order of first appearance. No recorded source means `stt_mixed`. */
  sources: TranscriptSource[];
  /** Seconds of silence, set only when longer than `gapDividerSec`, so a hole where the bot dropped is shown. */
  gapBefore?: number;
}

export interface GroupIntoTurnsOptions {
  /** Seconds; default 30. */
  maxGapSec?: number;
  /** Seconds; default two widest units (58). */
  gapDividerSec?: number;
  /** Seconds, for segments with no measured end. Default TRANSCRIPT_CHUNK_SEC. */
  chunkSec?: number;
  index?: SpeakerIndex;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Array order wins: segments are never reordered by `t`. Adding one can only extend the last turn or add a new
 * one, so earlier turns keep their `id`.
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
  /** `t` can arrive out of order. */
  const maxT: number[] = [];
  /** -Infinity when no segment measured one. */
  const measuredEnd: number[] = [];
  /** Duplicate segment ids must still give distinct, stable turn ids. */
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

  /** Never past the next turn's start, never before the turn's own last segment. */
  const estimated = (i: number): number => {
    const nextStart = turns[i + 1]?.tStart ?? Number.POSITIVE_INFINITY;
    return round1(Math.max(maxT[i], Math.min(maxT[i] + chunkSec, nextStart)));
  };

  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    const measured = measuredEnd[i] > Number.NEGATIVE_INFINITY;
    turn.tEnd = measured ? round1(Math.max(maxT[i], measuredEnd[i])) : estimated(i);
    if (i > 0) {
      // Against the estimate on purpose: see estimatedEnd.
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
 * `#t=<turnId>` from the copy-link button, or `#at=<seconds>` from the start of the recording, which is how a
 * CRM holds a moment. `null` for anything else.
 */
export type TranscriptMoment = { kind: "turn"; turnId: string } | { kind: "at"; seconds: number };

export function parseTranscriptMoment(hash: string): TranscriptMoment | null {
  if (hash.startsWith("#t=")) {
    const turnId = hash.slice(3);
    return turnId ? { kind: "turn", turnId } : null;
  }
  if (hash.startsWith("#at=")) {
    const raw = hash.slice(4);
    // No sign, exponent or hex, which Number() would accept.
    if (!/^\d+(\.\d+)?$/.test(raw)) return null;
    const seconds = Number(raw);
    return Number.isFinite(seconds) ? { kind: "at", seconds } : null;
  }
  return null;
}

/**
 * The last turn, in transcript order, that started at or before `seconds`, or the first turn. A whole number
 * means that whole second: a receiver cuts a start of 12.7 to 12, and the link must not land on the turn
 * before. `null` only when there are no turns.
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
