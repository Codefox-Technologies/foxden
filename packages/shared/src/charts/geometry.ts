/**
 * Pure chart arithmetic for server-rendered SVG on a fixed viewBox. y grows downward, and every function returns
 * points already flipped.
 */

/** An empty chart still draws, so every scale survives it. */
const EPSILON = 1e-9;

/** A fraction of the plot height. `max` is passed in so a group of charts can share one scale. */
export function barFraction(value: number, max: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (!Number.isFinite(max) || max <= EPSILON) return 0;
  return Math.min(1, value / max);
}

interface SparkShape {
  /** The line through the points. */
  line: string;
  /** The same line closed along the baseline, for the wash under it. */
  area: string;
  /** Where the last point sits, for the dot that marks "now". */
  last: { x: number; y: number } | null;
}

/**
 * Over a fixed 100 × `height` box. A flat series draws along the middle, not the floor: identical numbers are not
 * zeros.
 */
export function sparkShape(values: number[], height = 28, padding = 2): SparkShape {
  const usable = values.filter((v) => Number.isFinite(v));
  if (usable.length === 0) return { line: "", area: "", last: null };

  const top = padding;
  const bottom = height - padding;
  const min = Math.min(...usable);
  const max = Math.max(...usable);
  const span = max - min;

  const points = usable.map((value, i) => {
    const x = usable.length === 1 ? 100 : (i / (usable.length - 1)) * 100;
    const y = span <= EPSILON ? (top + bottom) / 2 : bottom - ((value - min) / span) * (bottom - top);
    return { x: round(x), y: round(y) };
  });

  const line = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x} ${p.y}`).join(" ");
  const area = `${line} L${points[points.length - 1]!.x} ${height} L${points[0]!.x} ${height} Z`;
  return { line, area, last: points[points.length - 1] ?? null };
}

/** The arc of a gauge, clockwise from the left, over `pct` of a half circle. */
export function gaugeArc(pct: number, radius = 42, stroke = 10): { path: string; length: number } {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
  const cx = 50;
  const cy = 50;
  const start = Math.PI; // due west
  const end = Math.PI + Math.PI * (clamped / 100);
  const x1 = cx + radius * Math.cos(start);
  const y1 = cy + radius * Math.sin(start);
  const x2 = cx + radius * Math.cos(end);
  const y2 = cy + radius * Math.sin(end);
  // A full half-circle as one arc has identical endpoints and disappears; an invisible nudge keeps it drawn.
  const x = clamped >= 100 ? x2 + 0.01 : x2;
  return {
    path: `M${round(x1)} ${round(y1)} A${radius} ${radius} 0 0 1 ${round(x)} ${round(y2)}`,
    length: round(Math.PI * radius * (clamped / 100)) + stroke * 0,
  };
}

/**
 * Round numbers for the gridlines. The last tick is at or above the largest value: scale the bars against THAT, or
 * the tallest runs past the top gridline.
 */
export function niceTicks(max: number, count = 4, integer = false): number[] {
  if (!Number.isFinite(max) || max <= EPSILON) return [0];
  const raw = max / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  let step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? magnitude * 10;
  // A count has no half: a step of 0.5, rounded by the formatter, gives two gridlines the same label.
  if (integer) step = Math.max(1, Math.ceil(step));
  const ticks: number[] = [];
  for (let t = 0; ; t += step) {
    ticks.push(round(t));
    if (t >= max || ticks.length > 20) break;
  }
  return ticks;
}

/** The top gridline: what a chart's bars are measured against. */
export function chartCeiling(max: number, count = 4, integer = false): number {
  const ticks = niceTicks(max, count, integer);
  return ticks[ticks.length - 1] ?? 0;
}

interface StackSegment {
  /** The value as given, after the same finite/negative guard every scale here uses. */
  value: number;
  /** Share of the total, 0–1. Across a stack these sum to exactly 1. */
  fraction: number;
  /** Where this segment starts, 0–1 — the sum of every fraction before it. */
  offset: number;
}

/**
 * The fractions sum to exactly 1: three rounded thirds would leave a hairline gap at the end of the bar. The drift
 * goes to the largest segment, where it is invisible. A total of nothing returns every fraction at 0.
 */
export function stackShape(values: number[]): StackSegment[] {
  const safe = values.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const total = safe.reduce((a, b) => a + b, 0);
  if (total <= EPSILON) {
    return safe.map((value) => ({ value, fraction: 0, offset: 0 }));
  }

  const fractions = safe.map((v) => v / total);
  // Rounded here, so `offset` and `fraction` agree: mixing rounded and unrounded ones makes a stack too long.
  const rounded = fractions.map((f) => round(f * 10000) / 10000);
  const drift = 1 - rounded.reduce((a, b) => a + b, 0);
  if (Math.abs(drift) > EPSILON) {
    let biggest = 0;
    for (let i = 1; i < rounded.length; i += 1) {
      if ((rounded[i] ?? 0) > (rounded[biggest] ?? 0)) biggest = i;
    }
    rounded[biggest] = round((rounded[biggest] ?? 0) + drift, 6);
  }

  let running = 0;
  return rounded.map((fraction, i) => {
    const offset = running;
    running += fraction;
    return { value: safe[i] ?? 0, fraction, offset: round(offset, 6) };
  });
}

interface TrendPoint {
  /** 0–100 across the plot, so the viewBox can be stretched to any card width. */
  x: number;
  /** Already flipped into SVG coordinates: 0 is the top of the plot. */
  y: number;
  value: number;
}

interface TrendShape {
  points: TrendPoint[];
  line: string;
  area: string;
}

/**
 * Drawn against a fixed ceiling from zero, unlike `sparkShape`, which scales to its own range. Pass the ceiling
 * `niceTicks` chose. Fill an empty period with 0 first: dropping it makes the time axis lie about its spacing.
 */
export function trendShape(values: number[], ceiling: number, height = 100): TrendShape {
  const usable = values.map((v) => (Number.isFinite(v) ? v : 0));
  if (usable.length === 0) return { points: [], line: "", area: "" };

  const top = ceiling > EPSILON ? ceiling : 1;
  const points = usable.map((value, i) => {
    // One reading sits in the middle: on the left edge half the dot would be clipped.
    const x = usable.length === 1 ? 50 : (i / (usable.length - 1)) * 100;
    const clamped = Math.min(Math.max(value, 0), top);
    return { x: round(x), y: round(height - (clamped / top) * height), value };
  });

  const line = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x} ${p.y}`).join(" ");
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const area = `${line} L${last.x} ${height} L${first.x} ${height} Z`;
  return { points, line, area };
}

/**
 * "YYYY-MM" of a calendar date held at UTC midnight, read back in UTC. Not the month an instant falls in: that is
 * `businessMonth`, which knows the instance's zone.
 */
export function monthKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * Both ends included, oldest first. Queries emit no row for an empty month, so draw this range and look each month
 * up. An inverted range, or a key that is not a month, is no months.
 */
export function monthRange(first: string, last: string): string[] {
  const [y, m] = first.split("-").map(Number);
  const keys: string[] = [];
  for (let d = new Date(Date.UTC(y!, m! - 1, 1)); ; d.setUTCMonth(d.getUTCMonth() + 1)) {
    const key = monthKey(d);
    if (key > last) break;
    keys.push(key);
    // Ten years is past any axis here; the stop is for a malformed bound.
    if (keys.length > 120) break;
  }
  return keys;
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-03" as "Mar 26". Not `Intl`: its en-GB short month is "Sep" or "Sept" depending on the server's ICU. */
export function monthLabel(key: string): string {
  const [y, m] = key.split("-");
  return `${MONTH_NAMES[Number(m) - 1] ?? key} ${(y ?? "").slice(2)}`;
}

/** Two decimals is well under an SVG's resolution and keeps the markup small. */
function round(n: number, dp = 2): number {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}
