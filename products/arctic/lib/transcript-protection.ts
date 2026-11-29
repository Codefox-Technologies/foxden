/**
 * What the meeting screen says about how a transcript is held at rest.
 *
 * Read from counts of `transcript_segments.key_id` (lib/db.ts
 * `getTranscriptProtection`), never from a setting: the badge claims only what
 * the rows show. A line sealed under a key that is no longer configured still
 * counts as sealed — it is encrypted, just not openable here.
 *
 * Pure and client-safe; the route computes the state, the badge renders it.
 */

export interface TranscriptProtectionCounts {
  /** Every transcript line this meeting has in the table. */
  lines: number;
  /** Lines encrypted (key_id is a key fingerprint). */
  sealed: number;
  /** Lines written before encryption, waiting for the background sweep (key_id NULL). */
  pending: number;
}

/**
 * - `encrypted`  every line is sealed
 * - `sealing`    some lines predate encryption and the sweep has not reached them
 * - `off`        lines were stored with no key configured
 * - `none`       no lines in the table, so nothing to claim either way
 */
export type TranscriptProtectionState = "encrypted" | "sealing" | "off" | "none";

export function transcriptProtectionState(c: TranscriptProtectionCounts): TranscriptProtectionState {
  if (c.lines === 0) return "none";
  if (c.sealed === c.lines) return "encrypted";
  if (c.pending > 0) return "sealing";
  return "off";
}
