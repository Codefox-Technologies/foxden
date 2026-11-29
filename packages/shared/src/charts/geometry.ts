/**
 * The arithmetic behind Fennec's charts, with no React and no colour in it.
 *
 * Every chart on the dashboard is server-rendered SVG on a fixed viewBox that
 * the card stretches — no charting library, no client bundle, nothing to
 * hydrate, and it resizes because the browser scales the viewBox rather than
 * because a script measured the container. That is also why the maths lives
 * here: geometry is the part that can be wrong in a way a screenshot does not
 * show, so it is pure and it is tested.
 *
 * Coordinates are SVG's: y grows downward, and every function returns points
 * already flipped so callers never have to think about it.
 */

/** A chart with nothing in it still has to draw, so every scale survives it. */
const EPSILON = 1e-9;

/**
 * Where the top of a bar sits, as a fraction of the plot height.
 *
 * `max` is passed in rather than derived so a group of charts can share one
 * scale — two columns on different cards mean nothing if each is scaled to its
 * own tallest bar.
 */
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
 * A sparkline over a fixed 100 × `height` box.
 *
 * A flat series draws along the middle rather than along the floor: a week of
 * identical numbers is not a week of zeros, and drawing it on the baseline
 * says the wrong thing at a glance.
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

interface FunnelRung {
  /** 0–1: how wide this rung is against the widest one. */
  width: number;
  /** The four corners, as an SVG `points` string. */
  points: string;
  y: number;
  height: number;
}

/**
 * A funnel as stacked trapezoids: each rung's top edge is its own width and
 * its bottom edge is the next rung's, so the slope IS the drop-off.
 *
 * The last rung is drawn as a rectangle, because a funnel that tapers to a
 * point implies a stage after the last one that nobody has.
 */
export function funnelShape(
  counts: number[],
  opts: { width?: number; height?: number; gap?: number } = {},
): FunnelRung[] {
  const width = opts.width ?? 100;
  const height = opts.height ?? 100;
  const gap = opts.gap ?? 2;
  if (counts.length === 0) return [];

  const max = Math.max(...counts, 0);
  const rungHeight = (height - gap * (counts.length - 1)) / counts.length;
  // A funnel with no leads is a funnel, not an error: every rung draws as a
  // hairline so the shape of the page does not change the day work starts.
  const widthOf = (n: number) => (max <= EPSILON ? 0.02 : Math.max(0.02, n / max));

  return counts.map((count, i) => {
    const y = i * (rungHeight + gap);
    const w = widthOf(count);
    const next = i === counts.length - 1 ? w : widthOf(counts[i + 1]!);
    const halfTop = (w * width) / 2;
    const halfBottom = (next * width) / 2;
    const mid = width / 2;
    const bottom = y + rungHeight;
    return {
      width: round(w),
      y: round(y),
      height: round(rungHeight),
      points: [
        `${round(mid - halfTop)},${round(y)}`,
        `${round(mid + halfTop)},${round(y)}`,
        `${round(mid + halfBottom)},${round(bottom)}`,
        `${round(mid - halfBottom)},${round(bottom)}`,
      ].join(" "),
    };
  });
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
  // A full half-circle drawn as one arc has identical endpoints and disappears;
  // nudging the sweep is invisible and keeps it drawn.
  const x = clamped >= 100 ? x2 + 0.01 : x2;
  return {
    path: `M${round(x1)} ${round(y1)} A${radius} ${radius} 0 0 1 ${round(x)} ${round(y2)}`,
    length: round(Math.PI * radius * (clamped / 100)) + stroke * 0,
  };
}

/**
 * Nice round numbers to rule a chart with — the ticks a person would have
 * chosen, so the gridlines read as 0 / 200k / 400k rather than 0 / 47.3k.
 *
 * The last tick is always at or above the largest value, and the caller scales
 * its bars against THAT rather than against the raw maximum. Otherwise the
 * tallest bar runs past the top gridline, which reads as a rendering fault
 * long before anybody reads it as a big number.
 */
export function niceTicks(max: number, count = 4, integer = false): number[] {
  if (!Number.isFinite(max) || max <= EPSILON) return [0];
  const raw = max / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  let step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? magnitude * 10;
  // An axis over things you can count has no half. Three deals over four
  // gridlines gave a step of 0.5, which a count formatter rounds — so the axis
  // read 0, 0, 1, 2, 2 and two lines carried the same label.
  if (integer) step = Math.max(1, Math.ceil(step));
  const ticks: number[] = [];
  for (let t = 0; ; t += step) {
    ticks.push(round(t));
    if (t >= max || ticks.length > 20) break;
  }
  return ticks;
}

/** The top gridline — what a chart's bars are measured against. */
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
 * One bar cut into proportional segments — "38 won, 12 lost, 50 open".
 *
 * The fractions are made to sum to exactly 1 rather than to whatever the
 * division left behind. Three thirds rounded independently come to 0.99, and
 * the missing hundredth shows up as a hairline of card background down the
 * right-hand end of the bar, which reads as a rendering fault. The drift is
 * given to the largest segment, where a hundredth of a percent is invisible;
 * giving it to the last one would make a 1% tail visibly wrong.
 *
 * A stack of nothing returns every fraction at 0, so the caller draws an empty
 * rail rather than dividing by zero.
 */
export function stackShape(values: number[]): StackSegment[] {
  const safe = values.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const total = safe.reduce((a, b) => a + b, 0);
  if (total <= EPSILON) {
    return safe.map((value) => ({ value, fraction: 0, offset: 0 }));
  }

  const fractions = safe.map((v) => v / total);
  // Rounding happens here, not in the markup, so `offset` and `fraction` agree
  // with each other -- an offset computed from unrounded fractions and a width
  // from rounded ones is how a stack ends up 0.3% too long.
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
 * A series over time, drawn against a fixed ceiling rather than its own range.
 *
 * This is the difference between a trend chart and `sparkShape`, and it is the
 * whole reason both exist. A sparkline sits inside a tile with no axis, so it
 * scales to its own min..max and reads as a shape; a chart with gridlines has
 * to sit on zero, because an axis that starts at the smallest value makes a
 * rise from 90 to 95 look like a rise from nothing to everything. The caller
 * passes the ceiling `niceTicks` chose, so the line lands on the gridlines the
 * chart is already drawing.
 *
 * A month with nothing in it is a 0, not a gap: dropping empty periods is how
 * a time axis ends up lying about its own spacing, with March sitting next to
 * June a centimetre apart. Callers fill their range before they get here.
 */
export function trendShape(values: number[], ceiling: number, height = 100): TrendShape {
  const usable = values.map((v) => (Number.isFinite(v) ? v : 0));
  if (usable.length === 0) return { points: [], line: "", area: "" };

  const top = ceiling > EPSILON ? ceiling : 1;
  const points = usable.map((value, i) => {
    // One reading has no span to spread across, so it sits in the middle
    // rather than on the left edge, where half the dot would be clipped.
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
 * The "YYYY-MM" of a calendar date held at UTC midnight — the form `monthRange`
 * walks months in — read back in UTC, where no zone can move it.
 *
 * Not the month an instant falls in. The monthly series are bucketed on the
 * business calendar, so that month is `businessMonth` in common/business-days,
 * which reads the instance's zone — something this module cannot do, because
 * the deals board imports it into the browser.
 */
export function monthKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * Every month from `first` to `last`, both "YYYY-MM" and both included, oldest
 * first — the spine a time axis is drawn on.
 *
 * Queries emit a row only for a month that had something in it, so plotting
 * them as they come puts February next to June and the axis reads as a run it
 * is not (see `trendShape`). Callers draw this range and look each month up,
 * so a quiet month is a zero rather than a gap. An inverted range, or a key
 * that is not a month, is no months, so the caller draws its empty state.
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

/**
 * "2026-03" as "Mar 26" — an axis has room for that and not for more.
 *
 * Spelled here rather than by `Intl`, whose en-GB short month is "Sep" or
 * "Sept" depending on the ICU the server was built with.
 */
export function monthLabel(key: string): string {
  const [y, m] = key.split("-");
  return `${MONTH_NAMES[Number(m) - 1] ?? key} ${(y ?? "").slice(2)}`;
}

/** Two decimals is well under an SVG's resolution and keeps the markup small. */
function round(n: number, dp = 2): number {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}
