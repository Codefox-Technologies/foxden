import type { TranscriptSegment } from "./types";

/** The one precondition for every way into Enhance. No server imports: the meeting screen reads it too. */

/** Characters; the same floor as `resolveSpeakers`. */
const MIN_TRANSCRIPT_CHARS = 200;

export const NOTHING_TO_ENHANCE =
  "Nothing to enhance yet: this meeting has no transcript, or too little of one to write notes from.";

/** null when it can be enhanced. */
export function enhanceBlocker(transcript: Pick<TranscriptSegment, "text">[]): string | null {
  const chars = transcript.reduce((n, s) => n + s.text.length, 0);
  return chars < MIN_TRANSCRIPT_CHARS ? NOTHING_TO_ENHANCE : null;
}
