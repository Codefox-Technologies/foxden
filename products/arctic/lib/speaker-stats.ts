import type { TranscriptSegment } from "./types";

/**
 * Summed per segment, never per turn: a turn bridges silence, which would count as speech. People talking over
 * each other are both credited, so `share` is of all speech, not of the meeting. One segment without a
 * measured end makes the whole result null: estimated ends would look exact and be wrong. Nothing is stored,
 * so a redaction or a rename always shows.
 */

export interface SpeakerTalk {
  /** Rounded to 0.1 s. */
  talkSec: number;
  /** Of all speech, 0 to 1, rounded to 0.001. */
  share: number;
}

/** Segments with the same `keyOf` are summed. Keys come in first-seen order; the caller sorts. */
export function talkTime<K>(
  segments: readonly TranscriptSegment[],
  keyOf: (segment: TranscriptSegment, index: number) => K,
): Map<K, SpeakerTalk> | null {
  const seconds = new Map<K, number>();
  let total = 0;
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (segment.tEnd == null) return null;
    const spoke = Math.max(0, segment.tEnd - segment.t);
    const key = keyOf(segment, i);
    seconds.set(key, (seconds.get(key) ?? 0) + spoke);
    total += spoke;
  }
  // Empty, or every span zero.
  if (total <= 0) return null;

  const out = new Map<K, SpeakerTalk>();
  for (const [key, sec] of seconds) {
    out.set(key, {
      talkSec: Math.round(sec * 10) / 10,
      share: Math.round((sec / total) * 1000) / 1000,
    });
  }
  return out;
}
