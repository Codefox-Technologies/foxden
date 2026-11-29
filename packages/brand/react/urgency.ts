/** Threshold arithmetic for marks. Durations are milliseconds; boundaries are inclusive.
 * The caller supplies now so SSR and hydration use the same instant. No timers live here.
 */
export type UrgencyTone = "attention" | "urgent";
export type AgeThresholds = { attention: number; urgent: number };
export type AgeInstant = Date | string | number;

export function meetsThreshold(value: number, threshold: number): boolean {
  return Number.isFinite(value) && Number.isFinite(threshold) && value >= threshold;
}

export function ageState(since: AgeInstant, now: AgeInstant, thresholds: AgeThresholds): { elapsed: number; tone?: UrgencyTone } | null {
  if (!Number.isFinite(thresholds.attention) || !Number.isFinite(thresholds.urgent) || thresholds.attention < 0 || thresholds.urgent < thresholds.attention)
    throw new RangeError("Age thresholds must be finite, non-negative and in ascending order.");
  const start = new Date(since).getTime();
  const end = new Date(now).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const elapsed = Math.max(0, end - start);
  const tone = meetsThreshold(elapsed, thresholds.urgent) ? "urgent" : meetsThreshold(elapsed, thresholds.attention) ? "attention" : undefined;
  return { elapsed, tone };
}

export const TAG_HUES = ["blue", "teal", "purple", "orange", "pink", "green", "yellow", "red", "grey"] as const;
export type TagHue = (typeof TAG_HUES)[number];

/** A form without a stored category hue keeps a stable default across renders. */
export function tagHueFor(name: string): TagHue {
  let hash = 0;
  for (const ch of name.trim().toLowerCase()) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return TAG_HUES[hash % TAG_HUES.length]!;
}
