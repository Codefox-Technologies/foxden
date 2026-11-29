import { HOUSE_LOCALE } from "./locale-defaults.ts";
import { FEEDBACK_MESSAGES, type FeedbackMessages } from "./messages/feedback.ts";
/** Feedback arithmetic. No DOM or React: progress is a task; a meter is a scale.
 * Invalid and empty scales stay empty, as Admin's Bar does. Meter thresholds
 * follow the native meter's three regions, including equality at each edge.
 */
export type MeterZone = "calm" | "attention" | "urgent";
export type NoticeLive = "off" | "polite" | "assertive";
export interface Measure { min: number; max: number; value: number; percent: number }

const finite = (value: number | undefined, fallback: number): number => value !== undefined && Number.isFinite(value) ? value : fallback;
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, Number.isNaN(value) ? min : value));

export function measure(value: number, min = 0, max = 100): Measure {
  min = finite(min, 0);
  max = Math.max(min, finite(max, 100));
  value = clamp(value, min, max);
  const span = max - min;
  // Halve only when subtraction overflows; normal small ranges retain precision.
  const fraction = Number.isFinite(span) ? (span === 0 ? 0 : (value - min) / span)
    : (value / 2 - min / 2) / (max / 2 - min / 2);
  return { min, max, value, percent: clamp(fraction * 100, 0, 100) };
}

/** Invalid totals describe unfinished work, not a zero-percent measurement. */
export function progressState(value = 0, max = 100, indeterminate = false, pendingLabel = FEEDBACK_MESSAGES.inProgress, locale = HOUSE_LOCALE, words: Pick<FeedbackMessages, "soFar"> = FEEDBACK_MESSAGES) {
  const unknownTotal = !Number.isFinite(max) || max <= 0;
  const pending = indeterminate || unknownTotal;
  const scale = measure(value, 0, unknownTotal ? 100 : max);
  const text = indeterminate ? pendingLabel : unknownTotal
    ? Number.isFinite(value) && value > 0 ? words.soFar(value.toLocaleString(locale)) : pendingLabel
    : `${Math.round(scale.percent)}%`;
  return { ...scale, indeterminate: pending, text };
}

export interface MeterOptions {
  value: number;
  min?: number;
  max?: number;
  low?: number;
  high?: number;
  optimum?: number;
  /** The middle range, in scale units (for example the middle half of durations). */
  range?: readonly [number, number];
  /** A median or target, in scale units. */
  tick?: number;
}

export function meterState({ value, min = 0, max = 100, low, high, optimum, range, tick }: MeterOptions) {
  const scale = measure(value, min, max);
  const lo = clamp(finite(low, scale.min), scale.min, scale.max);
  const hi = clamp(finite(high, scale.max), lo, scale.max);
  const best = clamp(finite(optimum, scale.min / 2 + scale.max / 2), scale.min, scale.max);
  let zone: MeterZone;
  if (best < lo) zone = scale.value <= lo ? "calm" : scale.value <= hi ? "attention" : "urgent";
  else if (best > hi) zone = scale.value >= hi ? "calm" : scale.value >= lo ? "attention" : "urgent";
  else zone = scale.value >= lo && scale.value <= hi ? "calm" : "attention";
  const position = (point: number) => measure(point, scale.min, scale.max).percent;
  const ends = range?.map(position).sort((a, b) => a - b);
  return { ...scale, low: lo, high: hi, optimum: best, zone, rangeStart: ends?.[0], rangeEnd: ends?.[1], tickPercent: tick === undefined ? undefined : position(tick) };
}

/** Counts are non-negative integers. Capping is visual; Badge names the full count. */
export function countText(value: number, max?: number, locale = HOUSE_LOCALE): string {
  const count = Math.max(0, Math.floor(finite(value, 0)));
  const cap = max === undefined ? undefined : Math.max(0, Math.floor(finite(max, 0)));
  const format = (n: number) => n.toLocaleString(locale);
  return cap !== undefined && count > cap ? `${format(cap)}+` : format(count);
}

/** Tone does not imply urgency. A form can explicitly request assertive feedback. */
export function noticeRole(live: NoticeLive = "polite"): "alert" | "status" {
  return live === "assertive" ? "alert" : "status";
}
