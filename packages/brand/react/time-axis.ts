import { HOUSE_LOCALE } from "./locale-defaults.ts";
/**
 * The time axis behind every den instrument (den canon v9, 7.7 and 8): where
 * a moment sits on a span, the ticks under it, and the zones it draws. The
 * past is the panel, "soon" a topaz band from now, a marker the accent's
 * square, "now" one ink hairline that never moves.
 *
 * Headless: `react/Now.tsx` draws it, and Node's tests import it directly.
 * Times are epoch milliseconds, so a product passes `Date.getTime()` or a
 * parsed timestamp and nothing here reads the clock.
 */

const DAY = 86_400_000;

export type AxisSpan = { start: number; end: number };

/** Where `at` falls on the span, 0 to 1, clamped. */
export function axisFraction(span: AxisSpan, at: number): number {
  const width = span.end - span.start;
  if (!(width > 0)) return 0;
  return Math.min(1, Math.max(0, (at - span.start) / width));
}

/** The same as a CSS percentage, rounded to two places. */
export function axisPercent(span: AxisSpan, at: number): string {
  return `${Math.round(axisFraction(span, at) * 10_000) / 100}%`;
}

export type AxisTick = { at: number; label: string; major: boolean };

/**
 * Day ticks for a span of days to a few months: every `every` days from the
 * first Monday-aligned day in the span (labelled with the day of the month),
 * plus a major tick at each month's first day (labelled with the month).
 * A day tick that would sit within two days of a major one is dropped, so
 * labels never collide. Dates are read in UTC, so a test and a browser in
 * another zone agree.
 */
export function axisTicks(span: AxisSpan, { every = 7, locale = HOUSE_LOCALE }: { every?: number; locale?: string } = {}): AxisTick[] {
  const month = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" });
  const ticks: AxisTick[] = [];
  const first = new Date(span.start);
  let m = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1);
  if (m < span.start) m = Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 1);
  const majors: number[] = [];
  for (; m <= span.end; ) {
    majors.push(m);
    const d = new Date(m);
    m = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  }
  // Day ticks on Mondays.
  const startDay = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), first.getUTCDate());
  const toMonday = (8 - new Date(startDay).getUTCDay()) % 7;
  for (let t = startDay + toMonday * DAY; t <= span.end; t += every * DAY) {
    if (t < span.start || majors.some((mj) => Math.abs(mj - t) < 2 * DAY)) continue;
    ticks.push({ at: t, label: String(new Date(t).getUTCDate()), major: false });
  }
  for (const mj of majors) ticks.push({ at: mj, label: month.format(mj), major: true });
  return ticks.sort((a, b) => a.at - b.at);
}

export type AxisZones = {
  /** The past: from the span's start to now, drawn on the panel. */
  past: { left: string; width: string } | null;
  /** "Soon": from now to `soonUntil`, a topaz band along the axis. */
  soon: { left: string; width: string } | null;
  /** Where the now line stands, or null when now is off the span. */
  now: string | null;
};

export function axisZones(span: AxisSpan, now: number, soonUntil?: number): AxisZones {
  const n = axisFraction(span, now);
  const onSpan = now >= span.start && now <= span.end;
  const pct = (f: number) => `${Math.round(f * 10_000) / 100}%`;
  const past = n > 0 ? { left: "0%", width: pct(n) } : null;
  const s = soonUntil === undefined ? n : axisFraction(span, soonUntil);
  const soon = s > n ? { left: pct(n), width: pct(s - n) } : null;
  return { past, soon, now: onSpan ? pct(n) : null };
}

/**
 * Which way a marker's label reads: to the right of its square, unless the
 * mark is behind now (an overdue deal's label stays behind the line rather
 * than crossing it) or near the span's end (past `flipAt`), when it reads to
 * the left.
 */
export function labelFlips(span: AxisSpan, at: number, now?: number, flipAt = 0.8): boolean {
  return (now !== undefined && at < now) || axisFraction(span, at) > flipAt;
}

/**
 * A marker's square, its area carrying a value: from `min` px for the
 * smallest value to `max` px for the largest, by square root so the area,
 * not the side, is proportional.
 */
export function markSize(value: number, largest: number, { min = 8, max = 18 }: { min?: number; max?: number } = {}): number {
  if (!(largest > 0) || !(value > 0)) return min;
  return Math.round(min + (max - min) * Math.sqrt(Math.min(1, value / largest)));
}

/** Which end of the span "now" sits near, so its tag never hangs off the edge. */
export function nowTagAlign(span: AxisSpan, now: number): "start" | "middle" | "end" {
  const f = axisFraction(span, now);
  return f < 0.06 ? "start" : f > 0.94 ? "end" : "middle";
}

/**
 * A wait against its thresholds (Culpeo's reply line and breach, any
 * product's "due within"): the gauge's fill and its tone. The fill reaches
 * the quarter mark at the first threshold and the end at the second.
 */
export function waitGauge(elapsed: number, line: number, breach: number): { fill: string; tone: "plain" | "attention" | "urgent" } {
  const tone = elapsed >= breach ? "urgent" : elapsed >= line ? "attention" : "plain";
  const f = elapsed <= line ? 0.25 * (elapsed / line) : 0.25 + 0.75 * Math.min(1, (elapsed - line) / (breach - line));
  return { fill: `${Math.round(Math.max(0, f) * 1000) / 10}%`, tone };
}

/**
 * How long a wait has been, as the words that go beside its gauge: "4m",
 * "3h", "3h 20m", "2d", "2d 4h". The largest unit that applies, and the next
 * one down only when it is not zero.
 *
 * It lives here because `waitGauge` does. The library owned the geometry and
 * not the wording, so every caller wrote its own formatter and two of them
 * already disagreed — the showroom spelling a wait `3h 0m` where a product
 * spelled it `3h`. A figure the suite draws the same way should read the same
 * way.
 *
 * Deliberately not `Intl.RelativeTimeFormat`: this is a duration on a gauge,
 * not a moment relative to now, and it has to stay short enough to sit inside
 * a 28px row.
 */
export function waitedWords(elapsed: number): string {
  const minutes = Math.floor(Math.max(0, elapsed) / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}

export type AxisLabelBox = {
  /** The mark's centre on the plot, in px. */
  x: number;
  /** The label on one line at its own width: name, gap and note. */
  width: number;
  /** The label with its note on a line under its name; omitted when it has no note. */
  stackWidth?: number;
  /** The narrowest cut: the note (the date) whole and the start of the name. Defaults to `width`. */
  minWidth?: number;
  /** From the mark's centre to the label's near edge: half the square and a gap. */
  pad?: number;
  /** Reads back from its mark first (behind now, or near the span's end, as `labelFlips`). */
  flip?: boolean;
};

export type SettledLabel = {
  /** Left edge on the plot, in px. */
  left: number;
  /** Width given, in px: the label's own, or less only when it had to be cut. */
  width: number;
  /** Above or below the track. */
  side: 'above' | 'below';
  /** Rows out from the track on that side, 0 nearest. */
  row: number;
  /** "start" reads on from the mark, "end" reads back to it. */
  align: 'start' | 'end';
  /** The note sits under the name, so the label takes two rows. */
  stacked: boolean;
};

export type SettleOptions = {
  /** Space kept between two labels on one row (default 8). */
  gap?: number;
  /** Where the now line stands on the plot, in px; omit when now is off the span. */
  now?: number;
  /** Space kept either side of the now line (default 6). */
  nowGap?: number;
};

/**
 * Places every label of a lane in measured pixels (den canon 7.7 and 8). A
 * label sits above or below the track beside its mark, reading on from it,
 * or back to it when `flip`. The now line is an obstacle: a label stays on
 * its mark's side of the line and flips before it would cross. A label that
 * meets another moves out a row (above, below, then the next pair) rather
 * than shrinking; one wider than its side of the line puts its note under its
 * name, and only then is its name cut, never its note (the date). Only a
 * note wider than its whole side may cross the line. Input order is kept.
 */
export function settleLabels(labels: readonly AxisLabelBox[], plotWidth: number, options: SettleOptions = {}): SettledLabel[] {
  const { gap = 8, now, nowGap = 6 } = options;
  const plot = Math.max(1, plotWidth);
  const nowOn = now !== undefined && now >= 0 && now <= plot;
  const levels: Array<Array<readonly [number, number]>> = [];
  const free = (level: number, left: number, right: number) => (levels[level] ?? []).every(([a, b]) => right + gap <= a || b + gap <= left);
  return labels.map(label => {
    const pad = Math.max(0, label.pad ?? 0);
    const x = Math.min(plot, Math.max(0, label.x));
    const side: readonly [number, number] = !nowOn ? [0, plot] : x <= now! ? [0, Math.max(0, now! - nowGap)] : [Math.min(plot, now! + nowGap), plot];
    const room = side[1] - side[0];
    const full = Math.max(1, label.width);
    const min = Math.min(full, Math.max(1, label.minWidth ?? full));
    const stack = label.stackWidth !== undefined && label.stackWidth < full ? Math.max(1, label.stackWidth) : undefined;
    const fit = full <= room ? { width: full, stacked: false, bounds: side }
      : stack !== undefined && stack <= room ? { width: stack, stacked: true, bounds: side }
      : min <= room ? { width: room, stacked: false, bounds: side }
      : { width: Math.min(plot, min), stacked: false, bounds: [0, plot] as const };
    const { width, stacked } = fit;
    const lo = fit.bounds[0], hi = fit.bounds[1] - width;
    const after = x + pad, before = x - pad - width;
    const order = label.flip ? [before, after] : [after, before];
    // Slid along its row, a label still touches its mark's padded edge, so it reads as that mark's.
    const near = [Math.max(lo, before), Math.min(hi, after)] as const;
    const range = near[0] <= near[1] ? near : [lo, hi] as const;
    const clear = (level: number, left: number) => free(level, left, left + width) && (!stacked || free(level + 2, left, left + width));
    for (let level = 0; ; level++) {
      const fits = (left: number) => left >= lo - 0.01 && left <= hi + 0.01 && clear(level, left);
      let left = order.find(fits);
      if (left === undefined) {
        const edges = [...(levels[level] ?? []), ...(stacked ? levels[level + 2] ?? [] : [])].flatMap(([a, b]) => [b + gap, a - gap - width]);
        left = [Math.min(range[1], Math.max(range[0], order[0]!)), ...edges]
          .filter(candidate => candidate >= range[0] - 0.01 && candidate <= range[1] + 0.01 && fits(candidate))
          .sort((a, b) => Math.abs(a - order[0]!) - Math.abs(b - order[0]!))[0];
      }
      if (left === undefined) continue;
      (levels[level] ??= []).push([left, left + width]);
      if (stacked) (levels[level + 2] ??= []).push([left, left + width]);
      const align = left === after ? 'start' : left === before || left + width / 2 < x ? 'end' : 'start';
      return { left, width, side: level % 2 === 0 ? 'above' : 'below', row: Math.floor(level / 2), align, stacked };
    }
  });
}
