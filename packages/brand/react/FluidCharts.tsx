import type { CSSProperties, ReactNode } from "react";
import Link from "next/link";
import { barFraction, chartCeiling, gaugeArc, niceTicks, sparkShape, stackShape, trendShape } from "../../shared/src/charts/geometry";
import { cx } from "./cx";

/**
 * Charts that fill their card: server-rendered, no script, no measured
 * container. A plot draws on a fixed viewBox (or in percentages) that the
 * card stretches, so it is right at every width a page is read at, and a page
 * with eight of them ships eight `<svg>` elements and nothing to hydrate.
 * Brand's `Charts.tsx` draws at explicit pixel widths with a data-table twin
 * and a tooltip layer, which a dashboard tile cannot afford; this family is
 * the tile and the card, and the two do not overlap.
 *
 * What it adds to the canon, deliberately:
 *  - **Status tones.** `success`, `warning` and `danger` are a win, a warning
 *    and a loss, for a series that means exactly that (won / lost, hit /
 *    missed). `Charts.tsx` bars them; here they are for outcomes only.
 *  - **Rows that act.** A bar row can be a link (the whole row is the target,
 *    soft-navigated), carry a node for its value and a quieter second line.
 *  - **A product's own families.** A tone that is none of the above names a
 *    custom property, `--fx-chart-<tone>`, which the product defines; an
 *    unnamed one falls back to the accent. Fennec's per-card families
 *    (outreach, leads, meetings) are that.
 *
 * Colour comes from roles, never a hex: `--fx-chart-focus` (the accent unless a
 * product repoints it for a card), `--fx-chart-success|warning|danger|neutral`
 * (the chassis status roles unless repointed). Arithmetic is
 * `@codefox/shared/charts/geometry`, tested there; what is here is markup.
 */
export type FluidTone = "accent" | "success" | "warning" | "danger" | "neutral" | (string & {});

const ROLE: Record<string, string> = {
  accent: "var(--fx-chart-focus, var(--fx-accent))",
  success: "var(--fx-chart-success, var(--fx-success))",
  warning: "var(--fx-chart-warning, var(--fx-warn))",
  danger: "var(--fx-chart-danger, var(--fx-danger))",
  neutral: "var(--fx-chart-neutral, var(--fx-muted-soft))",
};
/** The colour a tone paints with. */
export function fluidToneColor(tone: FluidTone = "accent"): string {
  return ROLE[tone] ?? `var(--fx-chart-${tone}, var(--fx-chart-focus, var(--fx-accent)))`;
}

const paint = (tone?: FluidTone): CSSProperties => ({ "--fx-chart-colour": fluidToneColor(tone) }) as CSSProperties;
const pct = (fraction: number) => Math.round(fraction * 100);

/** A trend line small enough to sit inside a tile. */
export function FluidSpark({ values, tone = "accent", height = 28, label = "Trend" }: {
  /** The readings, oldest first; all zero draws nothing rather than a flat rule. */
  values: readonly number[];
  /** The line's colour; defaults to the accent. */
  tone?: FluidTone;
  /** The drawing's own height in viewBox units, which sets how steep a change looks; defaults to 28. */
  height?: number;
  /** The chart's accessible name; defaults to "Trend". */
  label?: string;
}) {
  const { line, area, last } = sparkShape([...values], height);
  // A period with nothing in it drew as a rule straight across the tile, which reads as a chart rather than as "no data yet".
  if (!line || !values.some((v) => Number.isFinite(v) && v !== 0)) return null;
  return (
    // The dot is HTML over the SVG: the viewBox is stretched by different factors in x and y, so a circle inside it came out an ellipse, and the last point sits on the very edge, where half of it was clipped.
    <div className="fx-fchart-spark" style={paint(tone)}>
      <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" style={{ height: 32 }} role="img" aria-label={label}>
        <title>{label}</title>
        <path d={area} className="fx-fchart-fill" opacity={0.14} />
        {/* Non-scaling, or the line thins to a hair on a wide card and thickens on a narrow one. */}
        <path d={line} className="fx-fchart-stroke" strokeWidth={1.75} vectorEffect="non-scaling-stroke" />
      </svg>
      {last ? <span aria-hidden="true" className="fx-fchart-dot" style={{ left: `${last.x}%`, top: `${(last.y / height) * 100}%` }} /> : null}
    </div>
  );
}

/** "+12%" or "−3" beside a number, coloured by whether it is good news. */
export function FluidDelta({ value, suffix = "" }: {
  /** The change; null, zero or not a number draws nothing. */
  value: number | null;
  /** Written after the number, such as "%" or " pts". */
  suffix?: string;
}) {
  if (value === null || !Number.isFinite(value) || value === 0) return null;
  const up = value > 0;
  return (
    <span className="fx-fchart-delta" data-direction={up ? "up" : "down"}>
      <span aria-hidden="true">{up ? "▲" : "▼"}</span>
      {up ? "+" : "−"}
      {Math.abs(value)}
      {suffix}
    </span>
  );
}

export interface FluidStageBar {
  label: string;
  /** The row's identity, where its label is configurable and so not unique. Defaults to the label. */
  key?: string;
  /** Makes the whole row a link. */
  href?: string;
  /** What the bar is worth, in whatever unit the caller is drawing. */
  value: number;
  /** The part of it that is weighted: drawn solid inside the open bar. */
  weighted?: number;
  /** A plain count with no weighted part: the bar is drawn at full strength. */
  solid?: boolean;
  valueLabel: ReactNode;
  meta?: ReactNode;
  /** The row whose list is open under the bars: its link says so (aria-current) and its label stands out. */
  selected?: boolean;
}

/**
 * Open value by stage: one row per stage, the full bar its open value and the
 * solid part what it is worth after its own probability. Two lengths on one
 * row rather than two rows, because the question is "how much of that do we
 * believe" and the answer is the ratio between them.
 */
export function FluidStageBars({ rows }: {
  /** One row per stage, in pipeline order; none draws nothing. */
  rows: readonly FluidStageBar[];
}) {
  if (rows.length === 0) return null;
  const ceiling = chartCeiling(Math.max(...rows.map((r) => r.value), 0));
  return (
    <ul className="fx-fchart-rows" data-spacing="loose">
      {rows.map((row) => {
        const open = barFraction(row.value, ceiling);
        const weighted = barFraction(row.weighted ?? 0, ceiling);
        const body = (
          <>
            <div className="fx-fchart-row-head">
              <span className="fx-fchart-row-label" data-selected={row.selected || undefined}>{row.label}</span>
              <span className="fx-fchart-row-value">{row.valueLabel}</span>
            </div>
            <div className="fx-fchart-track" data-size="lg" title={row.weighted !== undefined ? `${row.label}: ${row.valueLabel} open` : `${row.label}: ${row.valueLabel}`}>
              <span className="fx-fchart-bar" style={{ width: `${open * 100}%`, opacity: row.solid ? 1 : 0.28 }} />
              {row.weighted !== undefined ? <span className="fx-fchart-bar" style={{ width: `${weighted * 100}%` }} /> : null}
            </div>
            {row.meta ? <div className="fx-fchart-meta">{row.meta}</div> : null}
          </>
        );
        return (
          <li key={row.key ?? row.label} style={paint("accent")}>
            {row.href ? <Link href={row.href} aria-current={row.selected ? "true" : undefined} className="fx-fchart-link">{body}</Link> : body}
          </li>
        );
      })}
    </ul>
  );
}

export interface FluidBarRow {
  /** What the row is. Carries the identity, so the bars need no colour of their own. */
  label: string;
  value: number;
  /** What the number reads as: "R 42 000", "12 calls". Defaults to the value. */
  valueLabel?: ReactNode;
  /** Makes the row a link. The whole row is the target, not just the label. */
  href?: string;
  /** Pulls one row out of the ramp: the stage you are filtered to, the one that is losing money. */
  tone?: FluidTone;
  /** A quieter second line under the bar: "12 open", "last seen 3 days ago". */
  meta?: ReactNode;
}

/**
 * Ranked horizontal bars: by source, by outcome, by owner, by reason.
 *
 * One hue, not a palette. The category is named on its own row, so colour is
 * free to carry magnitude instead of identity, which is also why this survives
 * a breakdown with eleven sources where a categorical ramp would run out at
 * five. Bars are measured against the largest row, not the total (a dozen rows
 * would all be slivers); `share` adds the percentage of the total where that
 * is the question.
 */
export function FluidBarList({ rows, share = false, max, emptyLabel, limit }: {
  /** The rows, in any order: they are ranked largest first. */
  rows: readonly FluidBarRow[];
  /** Also print each row's percentage of the total. */
  share?: boolean;
  /** Scale against this instead of the largest row, for two lists side by side. */
  max?: number;
  /** Shown instead of the bars when every row is zero. */
  emptyLabel?: ReactNode;
  /** Keep the top N and fold the rest into one "more" row. */
  limit?: number;
}) {
  const sorted = [...rows].sort((a, b) => b.value - a.value);
  const kept = limit && sorted.length > limit ? sorted.slice(0, limit) : sorted;
  const rest = limit && sorted.length > limit ? sorted.slice(limit) : [];
  const total = sorted.reduce((a, r) => a + (Number.isFinite(r.value) ? r.value : 0), 0);
  if (sorted.length === 0 || total <= 0) return <>{emptyLabel ?? null}</>;
  const foldTotal = rest.reduce((a, r) => a + r.value, 0);
  const shown: FluidBarRow[] = rest.length
    ? [
        ...kept,
        {
          label: `${rest.length} more`,
          value: foldTotal,
          // A row carries `valueLabel` when its number needs formatting (money, a duration). This list has the caller's rendered labels, not the function that made them, so the fold row prints its sum only where the rows print raw values too: otherwise 4 200 000 would sit under rows reading "R 42 000".
          valueLabel: rest.some((r) => r.valueLabel !== undefined) ? "" : undefined,
          tone: "neutral" as const,
        },
      ]
    : kept;
  // The ceiling includes the fold row, which is usually larger than any row it folded.
  const ceiling = max ?? Math.max(0, ...shown.map((r) => r.value));
  return (
    <ul className="fx-fchart-rows">
      {shown.map((row, i) => {
        const width = barFraction(row.value, ceiling) * 100;
        const body = (
          <>
            <div className="fx-fchart-row-head">
              <span className="fx-fchart-row-label">{row.label}</span>
              <span className="fx-fchart-row-figures">
                {share ? <span className="fx-fchart-share">{total > 0 ? Math.round((row.value / total) * 100) : 0}%</span> : null}
                <span className="fx-fchart-row-value">{row.valueLabel ?? row.value}</span>
              </span>
            </div>
            <div className="fx-fchart-track" title={`${row.label}: ${row.valueLabel ?? row.value}`}>
              {/* A row that exists but rounds to nothing still gets a sliver: an empty rail beside "1" reads as a bug. */}
              <span className="fx-fchart-bar" style={{ width: `${Math.max(width, row.value > 0 ? 1.5 : 0)}%` }} />
            </div>
            {row.meta ? <div className="fx-fchart-meta">{row.meta}</div> : null}
          </>
        );
        return (
          // Keyed by position: two rows can share a label (two opportunities with one title).
          <li key={`${i}:${row.label}`} style={paint(row.tone)}>
            {row.href ? <Link href={row.href} className="fx-fchart-link" data-hover="label">{body}</Link> : body}
          </li>
        );
      })}
    </ul>
  );
}

export interface FluidStackPart {
  key: string;
  label: string;
  /** The magnitude the segment is drawn from. Always a plain number. */
  value: number;
  /** How the figure reads in the legend: "R 42 000". Defaults to `value`. */
  valueLabel?: ReactNode;
  tone: FluidTone;
}

/**
 * One bar cut into parts: won / lost / open, sent / opened / bounced.
 *
 * A proportion is the one thing a row of three numbers cannot show. The legend
 * is always there rather than only on hover, because identity must never be
 * carried by colour alone, and each part is named with its own figure so the
 * exact numbers survive. Segments are separated by a hairline of the card's own
 * ground rather than a gap, so the bar still reads as one whole.
 */
export function FluidStackBar({ parts, emptyLabel, height = "md", legend = true }: {
  /** The parts, in the order they read left to right. */
  parts: readonly FluidStackPart[];
  /** Shown instead of the bar when every part is zero. */
  emptyLabel?: ReactNode;
  /** The bar's thickness: "sm" in a tile, "md" (the default) in a card. */
  height?: "sm" | "md";
  /** On by default; turn it off only where the parts are named right beside the bar (a score meter in a tile). */
  legend?: boolean;
}) {
  const segments = stackShape(parts.map((p) => p.value));
  const total = parts.reduce((a, p) => a + (Number.isFinite(p.value) && p.value > 0 ? p.value : 0), 0);
  if (total <= 0) return <>{emptyLabel ?? null}</>;
  return (
    <div>
      <div className="fx-fchart-stack" data-size={height} role="img" aria-label={parts.filter((p) => p.value > 0).map((p) => `${p.label}: ${p.value}`).join(", ")}>
        {parts.map((part, i) => {
          const fraction = segments[i]?.fraction ?? 0;
          if (fraction <= 0) return null;
          // A segment too narrow to label still answers a pointer; with no legend this is the only place its figure is written.
          return <span key={part.key} className="fx-fchart-segment" title={`${part.label}: ${part.valueLabel ?? part.value} (${pct(fraction)}%)`} data-after={i > 0 || undefined} style={{ ...paint(part.tone), width: `${fraction * 100}%` }} />;
        })}
      </div>
      {legend ? (
        <ul className="fx-fchart-legend">
          {parts.map((part, i) => (
            <li key={part.key} style={paint(part.tone)}>
              <span aria-hidden="true" className="fx-fchart-swatch" />
              <span className="fx-fchart-legend-label">{part.label}</span>
              <strong>{part.valueLabel ?? part.value}</strong>
              <span>{pct(segments[i]?.fraction ?? 0)}%</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export interface FluidColumnGroup {
  label: string;
  bars: Array<{ key: string; value: number; tone: FluidTone }>;
}

/**
 * Grouped columns: the months of a forecast, the series side by side. Ruled at
 * round numbers, and every column measured against the top gridline rather than
 * the tallest bar, so the tallest stops ON a line instead of running past it.
 */
export function FluidColumns({ groups, legend, format, height = 160, label, integer = false }: {
  /** One group per period, each with a bar per series, keyed as the legend is. */
  groups: readonly FluidColumnGroup[];
  /** Each series' name and colour, always drawn, since colour alone must not carry identity. */
  legend: ReadonlyArray<{ key: string; label: string; tone: FluidTone }>;
  /** How a gridline's number reads: money, a count, whatever. */
  format: (value: number) => string;
  /** The plot's height in pixels; defaults to 160. */
  height?: number;
  /** The axis counts things, so it may not step by a fraction (a chart topping out at 3 would rule 0 / 0.5 / 1 and round two lines onto one label). */
  integer?: boolean;
  /** The chart's accessible name. Without it a screen reader meets bare numbers. */
  label?: string;
}) {
  const max = Math.max(0, ...groups.flatMap((g) => g.bars.map((b) => b.value)));
  const ticks = niceTicks(max, 4, integer);
  const ceiling = ticks[ticks.length - 1] ?? 0;
  // Nothing to draw is not a chart of zeros: an axis with no columns is a hole in the page.
  if (groups.length === 0 || ceiling <= 0) return null;
  // The legend reads its tone off the bars, so a swatch cannot disagree with what is drawn, and an entry for a key no bar uses is dropped.
  const drawn = new Map<string, FluidTone>();
  for (const group of groups) for (const bar of group.bars) drawn.set(bar.key, bar.tone);
  const shown = legend.flatMap((l) => {
    const tone = drawn.get(l.key);
    return tone ? [{ ...l, tone }] : [];
  });
  const named = new Map(legend.map((l) => [l.key, l.label]));
  // A column under about 18px is a hairline nobody can read or hit: below that the plot scrolls in its own box. It counts the bars, not the groups (twelve months of three is thirty-six).
  const widest = Math.max(1, ...groups.map((g) => g.bars.length));
  const floor = Math.max(0, groups.length * widest * 18);
  return (
    <div>
      <ul className="fx-fchart-legend" data-flush="true">
        {shown.map((l) => (
          <li key={l.key} style={paint(l.tone)}>
            <span aria-hidden="true" className="fx-fchart-swatch" />
            {l.label}
          </li>
        ))}
      </ul>
      <div className="fx-fchart-plotrow" role="img" aria-label={label ?? groups.map((g) => `${g.label}: ${g.bars.map((b) => format(b.value)).join(" / ")}`).join("; ")}>
        {/* The scale as text rather than SVG, so it never scales oddly. */}
        <ul className="fx-fchart-scale" style={{ height }}>
          {ticks.map((t) => <li key={t}>{format(t)}</li>)}
        </ul>
        <div className="fx-fchart-scroll">
          <div className="fx-fchart-columns" style={{ height, minWidth: floor }}>
            <div aria-hidden="true" className="fx-fchart-grid">{ticks.map((t) => <span key={t} />)}</div>
            {groups.map((group) => (
              <div key={group.label} className="fx-fchart-group">
                {group.bars.map((bar) => (
                  // The key is `won` / `wtd`; the legend says "Won" and "Weighted", and the tooltip must not show an internal name.
                  <span key={bar.key} className="fx-fchart-column" title={`${group.label} · ${named.get(bar.key) ?? bar.key}: ${format(bar.value)}`} style={{ ...paint(bar.tone), height: `${barFraction(bar.value, ceiling) * 100}%`, minHeight: bar.value > 0 ? 2 : 0 }} />
                ))}
              </div>
            ))}
          </div>
          <div className="fx-fchart-xaxis" style={{ minWidth: floor }}>
            {groups.map((group) => <span key={group.label}>{group.label}</span>)}
          </div>
        </div>
      </div>
    </div>
  );
}

export interface FluidTrendPoint {
  /** What the reading sits under on the axis: "Mar", "wk 12", "2026-03". */
  label: string;
  value: number;
}

/**
 * One series over time, on an axis that starts at zero. It baselines at zero on
 * purpose: a trend scaled to its own smallest reading turns a quiet quarter
 * into a cliff, the most common way a chart lies. Every point carries a hit
 * target wide enough to hover, with the reading in its tooltip (a `title`, not
 * a script).
 */
export function FluidTrend({ points, tone = "accent", format, height = 160, label, integer = false }: {
  /** The readings, oldest first, each with the label its tooltip names. */
  points: readonly FluidTrendPoint[];
  /** The line's colour; defaults to the accent. */
  tone?: FluidTone;
  /** How a gridline and a tooltip read: money, a count, a duration. */
  format: (value: number) => string;
  /** The plot's height in pixels; defaults to 160. */
  height?: number;
  /** The chart's accessible name. Without it a screen reader meets bare numbers. */
  label?: string;
  /** The axis counts things, so it steps by whole numbers only. */
  integer?: boolean;
}) {
  if (points.length === 0) return null;
  const values = points.map((p) => (Number.isFinite(p.value) ? p.value : 0));
  const ticks = niceTicks(Math.max(0, ...values), 4, integer);
  const ceiling = ticks[ticks.length - 1] ?? 0;
  const { line, area, points: shape } = trendShape(values, ceiling, 100);
  // A run of zeros is a true answer, unlike an empty array, so it draws flat along the floor.
  const dotted = shape.length <= 24;
  // Twelve months fit, fifty-two weeks do not: keep the ends and thin the middle.
  const every = Math.max(1, Math.ceil(points.length / 12));
  return (
    <div style={paint(tone)} role="img" aria-label={label ?? points.map((p) => `${p.label}: ${format(p.value)}`).join("; ")}>
      <div className="fx-fchart-plotrow">
        <ul className="fx-fchart-scale" style={{ height }}>
          {ticks.map((t) => <li key={t}>{format(t)}</li>)}
        </ul>
        <div className="fx-fchart-trend">
          <div aria-hidden="true" className="fx-fchart-grid">{ticks.map((t) => <span key={t} />)}</div>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" style={{ height }} aria-hidden="true">
            <path d={area} className="fx-fchart-fill" opacity={0.14} />
            <path d={line} className="fx-fchart-stroke" strokeWidth={2} vectorEffect="non-scaling-stroke" />
          </svg>
          {/* Dots and hit targets are HTML over the SVG: anything round inside a stretched viewBox comes out an ellipse. */}
          {shape.map((p, i) => (
            <span key={`${i}:${points[i]!.label}`} title={`${points[i]!.label}: ${format(p.value)}`} className="fx-fchart-hit" style={{ left: `${p.x}%`, top: `${p.y}%` }}>
              {dotted ? <span aria-hidden="true" className="fx-fchart-point" /> : null}
            </span>
          ))}
        </div>
      </div>
      <div className="fx-fchart-plotrow">
        <span className="fx-fchart-scale-pad" aria-hidden="true">{format(ceiling)}</span>
        <div className="fx-fchart-trend-axis">
          {points.map((p, i) => i % every === 0 || i === points.length - 1
            // The ends are pulled inside the plot so neither runs off the card.
            ? <span key={`${i}:${p.label}`} data-end={i === 0 ? "start" : i === points.length - 1 ? "end" : undefined} style={{ left: `${shape[i]?.x ?? 0}%` }}>{p.label}</span>
            : null)}
        </div>
      </div>
    </div>
  );
}

/**
 * Attainment as a half dial. It is capped at the arc's end but not at the
 * number: a team at 140% reads "140%" under a full dial, because rounding the
 * figure down to what the drawing can hold would lie about the quarter.
 */
export function FluidGauge({ pct: value, caption, tone = "accent", emptyLabel = "No data yet" }: {
  /** Attainment as a percentage, past 100 allowed; null when there is nothing to measure. */
  pct: number | null;
  /** A line under the figure, such as what the target is. */
  caption?: ReactNode;
  /** The arc's colour; defaults to the accent. */
  tone?: FluidTone;
  /** Announced instead of a percentage when there is nothing to show. */
  emptyLabel?: string;
}) {
  const current = value ?? 0;
  return (
    <div className="fx-fchart-gauge" style={paint(tone)}>
      {/* No data draws an empty track and reads "—", and says so: "0%" is a number, and a wrong one (no target set is not nothing sold against it). */}
      <svg viewBox="0 0 100 56" role="img" aria-label={value === null ? emptyLabel : `${Math.round(current)}%`}>
        <path d={gaugeArc(100).path} className="fx-fchart-gauge-track" strokeWidth={9} />
        <path d={gaugeArc(current).path} className="fx-fchart-stroke" strokeWidth={9} />
        <text x={50} y={48} textAnchor="middle" className="fx-fchart-gauge-value">{value === null ? "—" : `${Math.round(current)}%`}</text>
      </svg>
      {caption ? <p className="fx-fchart-gauge-caption">{caption}</p> : null}
    </div>
  );
}

/**
 * A chart's own shape, in skeleton grey. A generic block was the right shape
 * for prose and the wrong one for a chart: the page reserved a block of the
 * correct height and then replaced it with a different silhouette, so every
 * chart visibly re-drew rather than resolved. These hold the geometry the real
 * mark lands on (bars that descend, columns of varying height under an axis, a
 * line with its dots, a funnel that narrows), at the heights the real ones use.
 */
export function FluidChartSkeleton({ form, rows = 5, height = 160 }: {
  /** The chart it stands in for, so the shape it holds is the one that lands. */
  form: "bars" | "columns" | "trend" | "funnel" | "gauge" | "stack";
  /** How many rows a bars or funnel skeleton draws; defaults to 5. */
  rows?: number;
  /** The plot's height in pixels, as the real chart's; defaults to 160. */
  height?: number;
}) {
  // A fixed pattern rather than random widths: a skeleton that reshuffles reads as content arriving and then changing.
  const widths = [92, 74, 58, 45, 34, 26, 20, 16];
  const heights = [78, 54, 88, 40, 66, 30, 72, 48];
  const Skel = ({ className, style }: { className?: string; style?: CSSProperties }) => <span className={cx("fx-skel fx-fchart-skel", className)} style={style} />;

  if (form === "bars") {
    return (
      <div aria-hidden="true" className="fx-fchart-skeleton" data-form="bars">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i}>
            <div className="fx-fchart-row-head">
              <Skel style={{ height: 12, width: `${Math.max(28, 64 - i * 6)}%` }} />
              <Skel style={{ height: 12, width: 32 }} />
            </div>
            <Skel style={{ height: 8, borderRadius: 999, width: `${widths[i % widths.length]}%` }} />
          </div>
        ))}
      </div>
    );
  }
  if (form === "stack") {
    return (
      <div aria-hidden="true">
        <Skel style={{ height: 12, width: "100%", borderRadius: 999 }} />
        <div className="fx-fchart-legend">
          {Array.from({ length: 3 }, (_, i) => <Skel key={i} style={{ height: 12, width: 80 }} />)}
        </div>
      </div>
    );
  }
  if (form === "gauge") {
    return (
      <div aria-hidden="true" className="fx-fchart-skeleton" data-form="gauge">
        {/* A half dial: the top half of a circle, flat side down. */}
        <div style={{ width: 112, height: 56, overflow: "hidden" }}><Skel style={{ width: 112, height: 112, borderRadius: "50%" }} /></div>
        <Skel style={{ height: 12, width: 96 }} />
      </div>
    );
  }
  if (form === "funnel") {
    return (
      <div aria-hidden="true" className="fx-fchart-skeleton" data-form="funnel">
        <div className="fx-fchart-skel-funnel">
          {Array.from({ length: rows }, (_, i) => (
            <Skel key={i} style={{ flex: 1, width: `${Math.max(24, 100 - i * (70 / Math.max(1, rows - 1)))}%`, marginInline: "auto" }} />
          ))}
        </div>
        <div className="fx-fchart-skel-labels">
          {Array.from({ length: rows }, (_, i) => (
            <div key={i} className="fx-fchart-row-head">
              <Skel style={{ height: 12, width: `${Math.max(30, 60 - i * 5)}%` }} />
              <Skel style={{ height: 12, width: 40 }} />
            </div>
          ))}
        </div>
      </div>
    );
  }
  // `columns` and `trend` share the axis-and-plot frame and differ only in what stands inside it.
  return (
    <div aria-hidden="true" className="fx-fchart-plotrow">
      <div className="fx-fchart-scale" style={{ height }}>{Array.from({ length: 5 }, (_, i) => <Skel key={i} style={{ height: 8, width: 24 }} />)}</div>
      <div className="fx-fchart-scroll">
        {form === "columns" ? (
          <div className="fx-fchart-columns" style={{ height }}>
            {heights.slice(0, rows + 2).map((h, i) => <Skel key={i} style={{ width: "100%", maxWidth: 16, height: `${h}%`, borderRadius: "3px 3px 0 0" }} />)}
          </div>
        ) : (
          <div className="fx-fchart-columns" style={{ height, position: "relative" }}>
            {/* The line, as a band across the middle third: a trend's dots live near where it runs. */}
            <Skel style={{ position: "absolute", insetInline: 0, height: 6, top: "38%", borderRadius: 999 }} />
          </div>
        )}
        <div className="fx-fchart-xaxis">{Array.from({ length: Math.min(rows + 2, 6) }, (_, i) => <Skel key={i} style={{ height: 8, width: 24 }} />)}</div>
      </div>
    </div>
  );
}
