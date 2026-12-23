/**
 * Foxden Admin counts a person "at the screen" only within a few minutes of seeing their browser itself. Growth's
 * server cannot make that sighting, so the browser makes it before material is read as the person.
 */

export type Sighting = "seen" | "signed_out" | "unreachable";

export function sightingOf(status: number | null): Sighting {
  if (status === null) return "unreachable";
  if (status === 401) return "signed_out";
  return status >= 200 && status < 300 ? "seen" : "unreachable";
}

/** A sighting is good for a minute, so a page and a press right after it ask Admin once. */
export const SIGHTING_FRESH_MS = 60_000;

/** Look again on the first refusal only, never in a loop. */
export function afterSighting(sighting: Sighting, lookedAgain: boolean): "look_again" | "signed_out" | "not_confirmed" | "unreachable" {
  if (sighting === "signed_out") return "signed_out";
  if (sighting === "unreachable") return "unreachable";
  return lookedAgain ? "not_confirmed" : "look_again";
}
