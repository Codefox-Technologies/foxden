/** The den's count-chart geometry, promoted from Fennec's chart-geometry.
 * Pure layout and contrast arithmetic, no DOM or clock. Counts are non-negative; absent or
 * non-finite readings occupy their original position as zero, never a gap.
 * Pass explicit zero readings for quiet periods and a complete time spine.
 */
import { CHARTS_MESSAGES } from './messages/charts.ts';
import type { PersonHue } from './person-hues.ts';
export type ChartRow = {
  /** Category name, retained in full in the table. */
  label: string;
  /** Current amount. */
  value: number;
  /** Previous amount for comparison. */
  back?: number;
  /** Weighted portion of the current amount; the overlay is capped at value. */
  weighted?: number;
  /** Stable category or stage colour. */
  tone?: ChartTone;
};
export type ChartSlot = 1 | 2 | 3 | 4 | 5;
export type ChartTone = "accent" | "neutral" | `stage-${ChartSlot}` | `sequential-${ChartSlot}` | `diverging-${ChartSlot}`;
/** Two marks a part of a whole may wear that a series never does, because they keep their canon meaning (canon 6).
 * They are for a split that is a read-out of how one measure stands, not a chart comparing series: Culpeo's open
 * conversations, split into held by people (the measure's own `accent`), held by the agent and held by nobody.
 * `machine` is the agent's part: a machine has no colour of its own (canon 7.6), so it takes the grey mark a party that
 * is not a person takes. `attention` is "needs doing", the topaz edge an attention tile wears (3.28:1 on white), for the
 * part someone has to pick up. Neither is a status colour, and neither reaches a series (`ChartTone`). */
export type PartTone = ChartTone | "machine" | "attention";
export type ChartPart = {
  label: string; value: number; series?: ChartSlot; tone?: PartTone;
  /** A part that is one person (or one company) wears their stored hue's mark (canon 7.9), never a series colour, so the
   * bar agrees with their face beside it; it wins over `series` and `tone`. Name them in the label: colour repeats identity. */
  hue?: PersonHue;
};
export type ChartSeries = { label: string; values: readonly number[]; series?: ChartSlot; tone?: ChartTone };
export const countValue = (value: number): number => Number.isFinite(value) && value > 0 ? value : 0;
const precise = (value: number): number => Number(value.toPrecision(12));

export function niceTicks(max: number, count = 4, integer = false): number[] {
  if (!Number.isFinite(max) || max <= 0) return [0, 1];
  const raw = max / Math.max(1, Math.min(10, count));
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  let step = ([1, 2, 2.5, 5, 10].find(n => n * magnitude >= raw) ?? 10) * magnitude;
  // An axis over things you can count has no half: two conversations over four gridlines gave a step of 0.5.
  // The same rule as shared/src/charts/geometry.ts's niceTicks, which FluidCharts draws.
  if (integer) step = Math.max(1, Math.ceil(step));
  return Array.from({ length: Math.ceil(precise(max / step)) + 1 }, (_, i) => precise(i * step));
}

export function linearScale(max: number, extent = 1): (value: number) => number {
  return value => max > 0 && Number.isFinite(max) ? Math.min(1, countValue(value) / max) * extent : 0;
}

/** Largest-remainder rounding: every non-empty whole prints exactly 100%. */
export function partsShape(values: readonly number[]) {
  const safe = values.map(countValue);
  const total = safe.reduce((a, b) => a + b, 0);
  const fractions = safe.map(value => total ? value / total : 0);
  const percents = fractions.map(f => Math.floor(f * 100));
  const order = fractions.map((f, i) => ({ i, remainder: f * 100 - percents[i]! })).sort((a, b) => b.remainder - a.remainder);
  const left = total ? 100 - percents.reduce((a, b) => a + b, 0) : 0;
  for (let n = 0; n < left; n++) percents[order[n]!.i]!++;
  let offset = 0;
  return safe.map((value, i) => {
    const part = { value, fraction: fractions[i]!, offset, percent: percents[i]! };
    offset += part.fraction;
    return part;
  });
}

/** A zero day is one pixel; a positive day has a two-pixel reading floor. */
export function sparkBars(values: readonly number[], width = 140, height = 36, max?: number) {
  const scale = linearScale(max ?? Math.max(0, ...values.map(countValue)), height - 4);
  const slot = width / Math.max(1, values.length);
  return values.map((v, index) => {
    const value = countValue(v);
    const h = value ? Math.max(2, scale(value)) : 1;
    const w = Math.min(24, slot * 0.64);
    return { value, index, x: index * slot + (slot - w) / 2, y: height - h, width: w, height: h };
  });
}

export function horizontalBars<T extends ChartRow>(rows: readonly T[], total?: number, ordered = false) {
  const scale = linearScale(total ?? Math.max(0, ...rows.flatMap(r => [countValue(r.value), countValue(r.back ?? 0)])));
  return rows.map(row => ({ ...row, value: countValue(row.value), fraction: scale(row.value), backFraction: scale(row.back ?? 0), weightedFraction: scale(Math.min(countValue(row.weighted ?? 0), countValue(row.value))) })).sort((a, b) => ordered ? 0 : b.value - a.value);
}

export function funnelSteps<T extends ChartRow>(steps: readonly T[]) {
  const values = steps.map(s => countValue(s.value));
  const max = Math.max(0, ...values);
  const peak = values.indexOf(max);
  return steps.map((step, i) => ({ ...step, value: values[i]!, fraction: linearScale(max)(values[i]!), initialPercent: values[0]! > 0 ? Math.round(values[i]! / values[0]! * 100) : null, dropNext: i < values.length - 1 ? Math.max(0, values[i]! - values[i + 1]!) : null, dropNextFraction: linearScale(max)(i < values.length - 1 ? Math.max(0, values[i]! - values[i + 1]!) : 0), dropPercent: i < values.length - 1 && values[i]! > 0 ? Math.round(Math.max(0, values[i]! - values[i + 1]!) / values[i]! * 100) : null, lostFraction: linearScale(max)(Math.max(0, (values[i - 1] ?? values[i]!) - values[i]!)), peak: max > 0 && i === peak, previousPercent: i > 0 && values[i - 1]! > 0 ? Math.round(values[i]! / values[i - 1]! * 100) : null }));
}

/** Preserve the input order of the largest four, folding the tail into slot five, named `other`. */
export function foldParts(parts: readonly ChartPart[], other = CHARTS_MESSAGES.other): ChartPart[] {
  const safe = parts.map((part, i) => ({ ...part, value: countValue(part.value), series: part.series ?? (Math.min(i + 1, 5) as ChartSlot) }));
  if (parts.length <= 5) return safe;
  const kept = new Set([...safe].sort((a, b) => b.value - a.value).slice(0, 4));
  return [...safe.filter(p => kept.has(p)).map((p, i) => ({ ...p, series: parts[safe.indexOf(p)]!.series ?? (i + 1) as ChartSlot })), { label: other, value: safe.reduce((sum, p) => sum + (kept.has(p) ? 0 : p.value), 0), tone: "neutral" }];
}

export function movingAverage(values: readonly number[], window = 7): number[] {
  const size = Math.max(1, Math.floor(window));
  return values.map((_, i) => {
    const slice = values.slice(Math.max(0, i - size + 1), i + 1);
    return slice.reduce((sum, v) => sum + countValue(v), 0) / slice.length;
  });
}

/** x may be timestamps; unequal intervals remain unequal on the plot. */
export function lineShape(values: readonly number[], ceiling: number, x?: readonly number[]) {
  const start = x?.[0] ?? 0;
  const end = x?.[values.length - 1] ?? values.length - 1;
  const scale = linearScale(ceiling, 100);
  const points = values.map((v, i) => ({ value: countValue(v), x: end === start ? 50 : ((x?.[i] ?? i) - start) / (end - start) * 100, y: 100 - scale(v) }));
  const line = points.map((p, i) => `${i ? "L" : "M"}${p.x} ${p.y}`).join(" ");
  const area = points.length ? `${line} L${points.at(-1)!.x} 100 L${points[0]!.x} 100 Z` : "";
  return { points, line, area };
}

function arcPoint(angle: number, radius: number, cx: number, cy: number) {
  return `${cx + Math.cos(angle) * radius} ${cy + Math.sin(angle) * radius}`;
}

export function donutShape(parts: readonly ChartPart[], width = 240, height = 240, inset = 20, other = CHARTS_MESSAGES.other) {
  const cx = width / 2, cy = height / 2, outer = Math.max(16, Math.min(width, height) / 2 - inset), inner = Math.max(4, outer - 24), radius = (outer + inner) / 2;
  const folded = foldParts(parts, other);
  const shape = partsShape(folded.map(p => p.value));
  const positive = shape.filter(p => p.value > 0).length;
  return folded.map((part, i) => {
    const share = shape[i]!;
    const start = -Math.PI / 2 + share.offset * Math.PI * 2;
    const end = start + share.fraction * Math.PI * 2;
    // Angular space is a surface gap, not a border painted over the data.
    const gap = positive > 1 ? Math.min(2 / radius, (end - start) / 2) : 0;
    const a = start + gap / 2, b = end - gap / 2, mid = (a + b) / 2;
    const path = !part.value ? "" : `M${arcPoint(a, outer, cx, cy)} A${outer} ${outer} 0 0 1 ${arcPoint(mid, outer, cx, cy)} A${outer} ${outer} 0 0 1 ${arcPoint(b, outer, cx, cy)} L${arcPoint(b, inner, cx, cy)} A${inner} ${inner} 0 0 0 ${arcPoint(mid, inner, cx, cy)} A${inner} ${inner} 0 0 0 ${arcPoint(a, inner, cx, cy)} Z`;
    return { ...part, ...share, path, outer, x: cx + Math.cos(mid) * radius, y: cy + Math.sin(mid) * radius };
  });
}

export function nearestPoint(positions: readonly number[], value: number): number {
  return positions.reduce((best, at, i) => best < 0 || Math.abs(at - value) < Math.abs(positions[best]! - value) ? i : best, -1);
}

/** Space end labels and retain leader lines to their real readings. */
export function labelPositions(values: readonly number[], min: number, max: number, gap = 18): number[] {
  const sorted = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value);
  const result: number[] = [];
  let previous = min - gap;
  for (const item of sorted) { result[item.index] = Math.max(min, item.value, previous + gap); previous = result[item.index]!; }
  let next = max + gap;
  for (const item of sorted.reverse()) { result[item.index] = Math.min(result[item.index]!, next - gap); next = result[item.index]!; }
  return result;
}

export type ChartTipPoint = {
  label: string;
  x: number;
  y: number;
  values: readonly { label: string; value: string }[];
  /** Percent-based rectangle, or an SVG path in the layer's viewBox. */
  hit?: { x: number; y: number; width: number; height: number };
  path?: string;
};

/** Source Sans 3 regular advances, in 1000 units/em, from scripts/fonts.
 * Font metrics keep server geometry deterministic without a canvas or DOM.
 * Unlisted glyphs reserve one em; native title and the table retain all text.
 */
const advances = [200,289,426,497,497,824,609,249,303,303,418,497,249,311,249,350,497,497,497,497,497,497,497,497,497,497,249,249,497,497,497,425,847,543,588,571,615,527,494,617,652,263,479,579,486,727,647,664,566,664,569,534,536,645,515,786,513,476,539,303,350,303,497,500,542,504,553,456,555,496,292,504,544,246,247,495,255,829,547,542,555,555,347,419,338,544,467,719,446,467,425,303,241,303,497];
export function textWidth(text: string, size = 12): number {
  return Math.ceil(Array.from(text).reduce((sum, ch) => sum + (advances[ch.codePointAt(0)! - 32] ?? 1000), 0) / 1000 * size);
}
export function fitLabel(text: string, width: number, size = 12): string {
  if (textWidth(text, size) <= width) return text;
  const chars = Array.from(text);
  while (chars.length && textWidth(`${chars.join("")}…`, size) > width) chars.pop();
  return chars.length ? `${chars.join("")}…` : "…";
}
export function labelColumn(labels: readonly string[], width: number): number {
  return Math.min(Math.max(0, ...labels.map(label => textWidth(label))), width * 0.4);
}
export function plotLayout(width = 600, height = 280, directLabels: readonly string[] = [], tickLabels: readonly string[] = []) {
  const left = Math.max(36, ...tickLabels.map(label => textWidth(label, 11) + 12));
  const margin = Math.max(16, ...directLabels.map(label => textWidth(label, 13) + 24));
  const w = Math.max(width, left + margin + 80), h = Math.max(120, height);
  const right = w - margin, top = 28, bottom = h - 40;
  return { width: w, height: h, left, right, top, bottom, text: { tick: 11, label: 12, direct: 13 },
    px: (percent: number) => left + percent / 100 * (right - left),
    py: (percent: number) => top + percent / 100 * (bottom - top) };
}
export type PlotLayout = ReturnType<typeof plotLayout>;
export function heatLayout(labels: readonly string[], columns: number, width = 600, height = 200) {
  const left = labelColumn(labels, width) + 12;
  const w = Math.max(width, left + columns * 44), h = Math.max(height, 32 + labels.length * 28);
  return { width: w, height: h, left, top: 32, cellWidth: (w - left) / Math.max(1, columns), cellHeight: (h - 32) / Math.max(1, labels.length) };
}

/** Opaque sRGB colours, either hex tokens or browser-computed rgb(). */
function luminance(colour: string): number {
  const hex = colour.trim().replace(/^#/, "");
  const rgb = /^[\da-f]{6}$/i.test(hex) ? hex.match(/../g)!.map(n => parseInt(n, 16) / 255)
    : /^[\da-f]{3}$/i.test(hex) ? [...hex].map(n => parseInt(n + n, 16) / 255)
    : colour.startsWith('color(srgb ') ? colour.slice(11).match(/[\d.]+/g)?.slice(0, 3).map(Number)
    : colour.match(/[\d.]+/g)?.slice(0, 3).map(n => Number(n) / 255);
  if (!rgb || rgb.length !== 3) throw new Error(`Expected an opaque sRGB colour: ${colour}`);
  const linear = rgb.map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722;
}
export function contrastRatio(a: string, b: string): number {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
export function textOn(fill: string, ink = 'rgb(24, 25, 32)'): 'ink' | 'white' {
  return contrastRatio(fill, ink) > 1.05 / (luminance(fill) + 0.05) ? 'ink' : 'white';
}

export function hbarLayout(labels: readonly string[], values: readonly string[], width = 320, height = labels.length * 40) {
  const label = labelColumn(labels, width);
  const value = Math.max(16, ...values.map(value => textWidth(value, 13) + 4));
  const w = Math.max(width, label + value + 48), h = Math.max(labels.length * 32, height);
  return { width: w, height: h, label, track: w - label - value - 24, rowHeight: h / Math.max(1, labels.length) };
}
/** HBars under a 420px container: each row's label and value on one line above a bar the full width wide, so the
 * bar never shrinks to a stub beside them. A weighted row adds its paired value on a line under the bar. */
export function hbarStackLayout(rows: number, width: number, height = 0, { size = "default", weighted = false }: { size?: "default" | "lg"; weighted?: boolean } = {}) {
  const bar = size === "lg" ? 16 : 8, barY = 22;
  const rowHeight = weighted ? barY + bar + 28 : barY + bar + 14;
  return { width: Math.max(1, width), height: Math.max(height, rows * rowHeight), rowHeight, textY: 14, barY, bar, pairedY: barY + bar + 15 };
}
export function gaugeLayout(width = 216, height = 140) {
  const radius = Math.max(12, Math.min(width / 2 - 20, height - 52));
  const cx = width / 2, baseline = radius + 20;
  return { cx, baseline, path: `M${cx - radius} ${baseline} A${radius} ${radius} 0 0 1 ${cx + radius} ${baseline}` };
}


/** Inclusive category-index bands, clipped to the available domain. */
export type ChartBand = {
  /** First category index, inclusive. */
  from: number;
  /** Last category index, inclusive. */
  to: number;
  /** Description exposed in the chart and the corresponding table rows. */
  label?: string;
};
export type DistributionGroup = ChartBand & {
  /** Group name below its bracket. */
  label: string;
  /** Position on the two-hue diverging scale, with grey at step three. */
  tone: `diverging-${ChartSlot}`;
  /** Optional group total; otherwise summed from the category values. */
  value?: number;
};
export function chartBands<T extends ChartBand>(bands: readonly T[], count: number, positions?: readonly number[]) {
  if (!count) return [];
  return bands.filter(b => Number.isFinite(b.from) && Number.isFinite(b.to) && b.to >= b.from && b.to >= 0 && b.from < count).map(b => {
    const from = Math.max(0, Math.floor(b.from)), to = Math.min(count - 1, Math.floor(b.to));
    return { ...b, from, to, start: positions ? from === 0 ? 0 : (positions[from - 1]! + positions[from]!) / 2 : from / count * 100,
      end: positions ? to === count - 1 ? 100 : (positions[to]! + positions[to + 1]!) / 2 : (to + 1) / count * 100 };
  });
}

/** Rank after assigning categorical identities, so sorting never recolours a part. */
export function rankedParts(parts: readonly ChartPart[], other = CHARTS_MESSAGES.other) {
  return foldParts(parts, other).sort((a, b) => b.value - a.value);
}

/** Reserve side gutters for value tags, wholly outside the ring with leader lines. */
export function donutTags(parts: readonly ChartPart[], width = 240, height = 240, format: (value: number) => string = String, other = CHARTS_MESSAGES.other) {
  const folded = foldParts(parts, other);
  const gutter = Math.max(20, ...folded.map(p => textWidth(format(p.value), 13) + 16));
  // Keep a 64px centre hole for the total. If a tag cannot fit outside that
  // ring, the legend carries its full value rather than squeezing the centre.
  const inset = Math.min(gutter + 8, Math.max(12, Math.min(width, height) / 2 - 56));
  const arcs = donutShape(parts, width, height, inset, other);
  const tags = arcs.map(arc => {
    const boxWidth = textWidth(format(arc.value), 13) + 8;
    const right = arc.x >= width / 2;
    return { ...arc, boxWidth, boxX: right ? width / 2 + arc.outer + 8 : width / 2 - arc.outer - 8 - boxWidth, boxY: arc.y - 10, right };
  });
  for (const right of [false, true]) {
    const side = tags.filter(t => t.right === right && t.value > 0);
    const positions = labelPositions(side.map(t => t.boxY), 4, height - 24, 24);
    side.forEach((tag, i) => { tag.boxY = positions[i]!; });
  }
  return tags.map(tag => ({ ...tag, showTag: tag.boxX >= 0 && tag.boxX + tag.boxWidth <= width }));
}

export type ChartAnswers = {
  /** The row's name (a question, an option). */
  label: string;
  /** Counts per category, in the chart's category order. */
  values: readonly number[];
};

/** Where category `index` of `count` sits on the two-hue diverging scale: most negative 1, neutral 3, most positive 5. */
export function divergingStep(index: number, count: number): ChartSlot {
  return (count > 1 ? 1 + Math.round(index / (count - 1) * 4) : 3) as ChartSlot;
}

/**
 * A stacked bar per row centred on its neutral answer (the middle category, split
 * across the centre), negative answers to its left and positive to its right.
 * Shares are of each row's own total, and every row shares one scale, so the
 * centre stands at the same place in all of them. `net` is positive minus
 * negative, in whole percent, leaving neutral out. Positions are 0 to 1. Tick
 * labels are written by `percent`, so they follow the chart's locale.
 */
export function divergingRows(rows: readonly ChartAnswers[], count: number, percent: (whole: number) => string = whole => `${whole}%`) {
  const mid = (count - 1) / 2;
  const shaped = rows.map(row => {
    const values = Array.from({ length: count }, (_, i) => countValue(row.values[i] ?? 0));
    const total = values.reduce((sum, v) => sum + v, 0);
    const shares = values.map(v => total > 0 ? v / total : 0);
    const side = (sign: -1 | 1) => shares.reduce((sum, s, i) => sum + (Math.sign(i - mid) === sign ? s : i === mid ? s / 2 : 0), 0);
    return { ...row, values, total, shares, negative: side(-1), positive: side(1),
      net: Math.round((shares.reduce((sum, s, i) => sum + (i > mid ? s : i < mid ? -s : 0), 0)) * 100) };
  });
  const left = Math.max(0, ...shaped.map(r => r.negative)), right = Math.max(0, ...shaped.map(r => r.positive));
  const scale = left + right > 0 ? 1 / (left + right) : 1;
  const centre = left * scale;
  // Ticks every 20%; the centre and every 40% are major, the ones a narrow plot keeps.
  const ticks: { at: number; label: string; major: boolean }[] = [];
  for (let p = -Math.floor(left * 5 + 1e-9) / 5; p <= right + 1e-9; p = Math.round((p + 0.2) * 10) / 10) ticks.push({ at: centre + p * scale, label: percent(Math.round(Math.abs(p) * 100)), major: Math.round(Math.abs(p) * 10) % 4 === 0 });
  return {
    centre, ticks,
    rows: shaped.map(row => {
      let at = centre - row.negative * scale;
      const segments = row.shares.map((share, i) => {
        const segment = { value: row.values[i]!, share, percent: Math.round(share * 100), left: at, width: share * scale, step: divergingStep(i, count) };
        at += share * scale;
        return segment;
      });
      return { label: row.label, total: row.total, net: row.net, segments };
    }),
  };
}

/**
 * Rankings as rows of 100% stacked bars, one segment per rank, ordered by mean
 * rank (lower is more important; ties keep their input order). Shares are of
 * each row's own total.
 */
export function rankedRows(rows: readonly ChartAnswers[], count: number) {
  return rows.map((row, order) => {
    const values = Array.from({ length: count }, (_, i) => countValue(row.values[i] ?? 0));
    const total = values.reduce((sum, v) => sum + v, 0);
    const mean = total > 0 ? values.reduce((sum, v, i) => sum + v * (i + 1), 0) / total : null;
    return { label: row.label, values, total, mean, order, shares: values.map(v => total > 0 ? v / total : 0) };
  }).sort((a, b) => (a.mean ?? Infinity) - (b.mean ?? Infinity) || a.order - b.order);
}

/** A rank's step on the sequential ramp: the first rank darkest (5), each later one a step lighter. */
export function rankStep(index: number, count: number): ChartSlot {
  return (count > 5 ? 5 - Math.round(index / (count - 1) * 4) : Math.max(1, 5 - index)) as ChartSlot;
}
