import type { TranscriptSegment } from "./types";

/**
 * Talk time per speaker, for one meeting.
 *
 * Summed per segment (`tEnd - t`), never per turn span: a turn bridges up to
 * 30 s of silence (DEFAULT_TURN_MAX_GAP_SEC in transcript-turns.ts), so a span
 * would count pauses as speech. Two people talking over each other are both
 * credited for the overlap, which is why `share` is a share of all speech and
 * not of the meeting's length.
 *
 * Measured or nothing: a segment without a measured end (legacy rows, untimed
 * backends) makes the whole result null, and callers keep showing line or
 * turn counts. Estimating those ends at one chunk would make the figures look
 * exact while being off by up to 15 s a line. On prod, every
 * segment from the previous 30 days carried `tEnd`, and about 60% all-time.
 *
 * Nothing is persisted. Redaction deletes segments, so reading the live
 * transcript is always the redacted truth, and a rename moves the figures
 * with it.
 *
 * Pure. No React, no DOM, no I/O.
 */

export interface SpeakerTalk {
  /** Seconds of speech, rounded to 0.1 s. */
  talkSec: number;
  /** This speaker's fraction of all speech, 0 to 1, rounded to 0.001. */
  share: number;
}

/**
 * `keyOf` decides who a segment belongs to; segments with the same key are
 * summed, so passing a display name folds two renamed identities into one.
 * Keys come back in first-seen order; sorting is the caller's.
 */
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
  // Empty, or every span zero: there is no share to draw.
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
