import type { TranscriptSegment } from "./types";

/**
 * Whether a meeting has enough transcript for Enhance to write from: the one
 * precondition for every way in (the web route, the Enhance button and its
 * template picker, the MCP `enhance_meeting` tool, and the queue that runs
 * them all), and the one sentence that says why not. No server imports, so
 * the meeting screen can read it too.
 */

/** Below this many characters of transcript there is nothing to write notes from (the same floor as `resolveSpeakers`). */
export const MIN_TRANSCRIPT_CHARS = 200;

export const NOTHING_TO_ENHANCE =
  "Nothing to enhance yet: this meeting has no transcript, or too little of one to write notes from.";

/** `NOTHING_TO_ENHANCE` when the transcript is too short to enhance, else null. */
export function enhanceBlocker(transcript: Pick<TranscriptSegment, "text">[]): string | null {
  const chars = transcript.reduce((n, s) => n + s.text.length, 0);
  return chars < MIN_TRANSCRIPT_CHARS ? NOTHING_TO_ENHANCE : null;
}
