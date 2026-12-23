/**
 * Durations are milliseconds; boundaries are inclusive. The caller supplies now so SSR and hydration use the same
 * instant.
 */
export type UrgencyTone = "attention" | "urgent";

export function meetsThreshold(value: number, threshold: number): boolean {
  return Number.isFinite(value) && Number.isFinite(threshold) && value >= threshold;
}

export const TAG_HUES = ["blue", "teal", "purple", "orange", "pink", "green", "yellow", "red", "grey"] as const;
export type TagHue = (typeof TAG_HUES)[number];

/** A form without a stored category hue keeps a stable default across renders. */
export function tagHueFor(name: string): TagHue {
  let hash = 0;
  for (const ch of name.trim().toLowerCase()) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return TAG_HUES[hash % TAG_HUES.length]!;
}
