/**
 * From the rows' `key_id`, never from a setting: the badge claims only what the rows show. A line whose key is
 * no longer configured still counts as sealed. Client-safe.
 */

export interface TranscriptProtectionCounts {
  lines: number;
  /** key_id is a key fingerprint. */
  sealed: number;
  /** key_id NULL: from before encryption, waiting for the sweep. */
  pending: number;
}

/**
 * `encrypted`: every line is sealed. `sealing`: the sweep has not reached some yet. `off`: stored with no key
 * configured. `none`: no lines, so nothing to claim.
 */
export type TranscriptProtectionState = "encrypted" | "sealing" | "off" | "none";

export function transcriptProtectionState(c: TranscriptProtectionCounts): TranscriptProtectionState {
  if (c.lines === 0) return "none";
  if (c.sealed === c.lines) return "encrypted";
  if (c.pending > 0) return "sealing";
  return "off";
}
