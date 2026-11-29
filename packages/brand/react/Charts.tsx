import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { cx } from "./cx";
import { HOUSE_LOCALE } from "./locale-defaults";
import { CHARTS_MESSAGES, type ChartsMessages } from "./messages/charts";
import { NowLine } from "./Now";
import { HeatSurface } from "./ChartFrame";
import { ChartTip } from "./ChartTip";
import { Icon } from "./icons";
import { chartBands, rankedParts, donutTags, divergingRows, divergingStep, rankedRows, rankStep, type ChartAnswers, type ChartBand, type DistributionGroup, hbarLayout, hbarStackLayout, gaugeLayout, fitLabel, textWidth, plotLayout, heatLayout, type PlotLayout, countValue, donutShape, foldParts, funnelSteps, horizontalBars, labelPositions, lineShape, movingAverage, niceTicks, partsShape, sparkBars, type ChartPart, type ChartRow, type ChartSeries, type ChartSlot, type ChartTipPoint, type ChartTone, type PartTone } from "./chart-geometry";

/** Server-rendered count charts at explicit CSS pixel dimensions.
 * The data-table twin follows Pampas' Figure: its wrapper, never its table,
 * may be visually hidden. Full plots scroll inside their own frame on small
 * screens. ChartFrame measures a container without scaling any SVG text.
 * All counts are non-negative. Supply complete time buckets, including zeros.
 * Set interactive=false and tableView="hidden" inside a linked/filter Figure.
 * Give series explicit slots to keep their identity stable across filtering.
 */
export type { ChartAnswers, ChartBand, DistributionGroup, ChartPart, ChartRow, ChartSeries, ChartSlot, ChartTone, PartTone } from "./chart-geometry";
export type ValueFormat = (value: number) => string;
// Charts render on the server, where LocaleProvider cannot reach: their numbers follow the lang attribute, else en-GB.
const numberIn = (locale?: string): ValueFormat => { const intl = new Intl.NumberFormat(locale || HOUSE_LOCALE, { maximumFractionDigits: 2 }); return value => intl.format(value); };
const compactIn = (locale?: string): ValueFormat => { const intl = new Intl.NumberFormat(locale || HOUSE_LOCALE, { notation: "compact", maximumFractionDigits: 1 }); return value => intl.format(value); };
/** A percentage given whole (45 for 45%), in the locale's own form: 45% in en-GB, 45 % in fr-FR. */
const percentIn = (locale?: string, signed = false) => {
  const intl = new Intl.NumberFormat(locale || HOUSE_LOCALE, { style: "percent", maximumFractionDigits: 20, useGrouping: false, signDisplay: signed ? "exceptZero" : "auto" });
  return (whole: number) => intl.format(Number((whole / 100).toPrecision(15)));
};
const wordsOf = (words?: Partial<ChartsMessages>): ChartsMessages => ({ ...CHARTS_MESSAGES, ...words });
export interface ChartProps extends Omit<ComponentProps<"figure">, "children"> {
  /** Accessible chart name and caption for its data table. */
  label: string;
  /** Requested plot width in CSS pixels; defaults depend on chart type. */
  width?: number;
  /** Requested plot height in CSS pixels; defaults depend on chart type. */
  height?: number;
  /** Formats values; defaults to numbers with up to two decimal places in the lang attribute's locale, else en-GB. */
  format?: ValueFormat;
  /** Data table presentation; defaults to a toggle, except sparklines default to hidden. */
  tableView?: "toggle" | "hidden" | "open";
  /** Enables pointer and keyboard readouts; true by default except for sparklines. */
  interactive?: boolean;
  /** Announces an update while retaining the existing data. */
  loading?: boolean;
  /** Message shown without readings; defaults to "No readings yet.". */
  emptyMessage?: string;
  /** The chart's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<ChartsMessages>;
}

type TableRow = { label: string; values: readonly (string | number)[] };
function DataTable({ label, columns, rows, view = "toggle", m }: { label: string; columns: readonly string[]; rows: readonly TableRow[]; view?: ChartProps["tableView"]; m: ChartsMessages }) {
  const table = <div className="fx-chart-table-scroll"><table className="fx-chart-table"><caption>{label}</caption><thead><tr><th scope="col">{m.category}</th>{columns.map((name, i) => <th scope="col" key={i}>{name}</th>)}</tr></thead><tbody>{rows.map((row, i) => <tr key={i}><th scope="row">{row.label}</th>{row.values.map((value, j) => <td key={j}>{value}</td>)}</tr>)}</tbody></table></div>;
  return view === "hidden" ? <div className="fx-chart-hidden">{table}</div> : <details className="fx-chart-data" open={view === "open" || undefined}><summary>{m.viewDataTable}</summary>{table}</details>;
}
function Frame({ label, summary, columns, rows, children, legend, tableView, interactive: _interactive, loading, emptyMessage, format: _format, width: _width, height: _height, words, className, ...props }: ChartProps & { summary: string; columns: readonly string[]; rows: readonly TableRow[]; children: ReactNode; legend?: ReactNode }) {
  const m = wordsOf(words);
  return <figure {...props} className={cx("fx-chart", className)} aria-label={label} aria-busy={loading || undefined}>
    {loading && <span className="fx-chart-loading" role="status">{m.updating(label)}</span>}
    {rows.length ? <>{legend}{children}<DataTable label={label} columns={columns} rows={rows} view={tableView} m={m} /></> : <div className="fx-chart-empty" role="img" aria-label={summary}>{emptyMessage ?? m.noReadings}</div>}
  </figure>;
}

const tones = {
  accent: "var(--fx-accent)", neutral: "var(--fx-grey-mark, var(--fx-muted))",
  machine: "var(--fx-grey-mark, var(--fx-muted))", attention: "var(--fx-attention-edge, var(--fx-muted))",
  "stage-1": "var(--fx-stage-1, var(--fx-accent))", "stage-2": "var(--fx-stage-2, var(--fx-accent))", "stage-3": "var(--fx-stage-3, var(--fx-accent))", "stage-4": "var(--fx-stage-4, var(--fx-accent))", "stage-5": "var(--fx-stage-5, var(--fx-accent))",
  "sequential-1": "var(--fx-sequential-1, var(--fx-accent-soft))", "sequential-2": "var(--fx-sequential-2, var(--fx-accent-soft))", "sequential-3": "var(--fx-sequential-3, var(--fx-accent))", "sequential-4": "var(--fx-sequential-4, var(--fx-accent))", "sequential-5": "var(--fx-sequential-5, var(--fx-accent))",
} as Record<PartTone, string>;
// The diverging pair: series 1 and series 2 at the poles, grey at the middle, and steps 2 and 4 a lighter cut of
// their pole so a five-answer scale reads as five. Never the status tones.
for (const step of [1, 2, 3, 4, 5] as const) {
  const pole = step < 3 ? "var(--fx-series-1, var(--fx-accent))" : "var(--fx-series-2, var(--fx-muted))";
  const fallback = step === 3 ? "var(--fx-grey-mark, var(--fx-muted))" : step === 2 || step === 4 ? `color-mix(in oklab, ${pole} 55%, var(--fx-surface))` : pole;
  tones[`diverging-${step}`] = `var(--fx-diverging-${step}, ${fallback})`;
}
const colours = ["var(--fx-series-1, var(--fx-accent))", "var(--fx-series-2, var(--fx-muted))", "var(--fx-series-3, var(--fx-accent))", "var(--fx-series-4, var(--fx-muted))", "var(--fx-series-5, var(--fx-muted))"];
type Coloured = { series?: ChartSlot; tone?: PartTone; hue?: ChartPart["hue"] };
function colour(part: Coloured, index = 0): string { return part.hue ? `var(--fx-person-${part.hue}-mark, var(--fx-muted))` : part.tone ? tones[part.tone] : colours[(part.series ?? Math.min(index + 1, 5)) - 1]!; }
function style(part: Coloured, index = 0): CSSProperties { return { "--fx-chart-colour": colour(part, index) } as CSSProperties; }
function summaryOf(label: string, values: readonly number[], format: ValueFormat, m: ChartsMessages) {
  const safe = values.map(countValue);
  return safe.length ? m.readingsSummary(label, safe.length, format(Math.min(...safe)), format(Math.max(...safe)), format(safe.at(-1)!)) : m.emptySummary(label);
}

export interface LegendItem extends Omit<ChartPart, "value"> {
  /** Optional numeric value to format, or ready-to-display text. */
  value?: number | string;
  /** Optional percentage displayed with a percent sign, on a 0 to 100 scale. */
  percent?: number;
  /** Draws a line key instead of a filled swatch. */
  line?: boolean;
  /** Uses the dashed key treatment. */
  dashed?: boolean;
}
/** Displays chart series keys with optional formatted values and percentage shares. */
export function Legend({ items, format: given, words, className, ...props }: Omit<ComponentProps<"ul">, "children"> & {
  /** Series keys in display order, with optional values and percentages. */
  items: readonly LegendItem[];
  /** Formats values; defaults to numbers with up to two decimal places in the lang attribute's locale, else en-GB. */
  format?: ValueFormat;
  /** The chart family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<ChartsMessages>;
}) {
  const format = given ?? numberIn(props.lang), percent = percentIn(props.lang);
  return <ul {...props} className={cx("fx-chart-legend", className)} aria-label={props["aria-label"] ?? wordsOf(words).chartKey}>{items.map((item, i) => <li key={i}><i aria-hidden="true" className={cx("fx-chart-key", item.line && "fx-chart-key-line", item.dashed && "fx-chart-key-dashed")} style={style(item, i)} /><span>{item.label}</span>{item.value != null && <strong>{typeof item.value === "number" ? format(item.value) : item.value}</strong>}{item.percent != null && <span>{percent(item.percent)}</span>}</li>)}</ul>;
}

export interface SparklineProps extends ChartProps {
  /** Non-negative counts in chronological order, including zero buckets. */
  values: readonly number[];
  /** Marks the final reading as today when true, or the supplied zero-based index. */
  today?: boolean | number;
  /** Optional shared ceiling for comparing several sparklines. */
  max?: number;
  /** Uniform accent or neutral bars; omitted retains the final-reading highlight. */
  tone?: "accent" | "neutral";
  /** Adds a dashed zero baseline below the bars. */
  zeroBaseline?: boolean;
  /** Plot height in CSS pixels, with a 16-pixel minimum; defaults to 36. */
  height?: number;
  /** What one bar counts, which names each bar to a screen reader and in the data table; defaults to day. */
  period?: "day" | "week";
}
/** Shows an inline sequence of count bars with a highlighted final or chosen reading. */
export function Sparkline({ values, today, max, tone, zeroBaseline = false, width = 140, height = 36, period = "day", format: given, interactive = false, tableView = "hidden", ...props }: SparklineProps) {
  const format = given ?? numberIn(props.lang), m = wordsOf(props.words);
  const plotHeight = Math.max(16, height);
  const bars = sparkBars(values, width, plotHeight, max);
  const marked = typeof today === "number" ? today : values.length - 1;
  const markLabel = today !== undefined && today !== false ? (period === "week" ? m.thisWeek : m.today) : m.lastReading;
  const [point, row] = period === "week" ? [m.weekPoint, m.weekRow] : [m.dayPoint, m.dayRow];
  const summary = summaryOf(props.label, values, format, m);
  const points = bars.map(b => ({ label: point(b.index + 1, b.index === marked ? markLabel : undefined), x: (b.x + b.width / 2) / width * 100, y: b.y / plotHeight * 100, values: [{ label: props.label, value: format(b.value) }] }));
  return <Frame {...props} format={format} tableView={tableView} summary={summary} columns={[props.label]} rows={bars.map(b => ({ label: row(b.index + 1, b.index === marked ? markLabel : undefined), values: [format(b.value)] }))}>
    <div className="fx-chart-plot fx-chart-spark" style={{ width, height: plotHeight }}><svg width={width} height={plotHeight} role="img" aria-label={summary} className="fx-chart-svg"><title>{summary}</title>{zeroBaseline && <line x1={0} x2={width} y1={plotHeight - 0.5} y2={plotHeight - 0.5} className="fx-chart-zero" />}{bars.map(b => <rect key={b.index} x={b.x} y={b.y} width={b.width} height={b.height} rx={b.value ? 2 : 0} className="fx-chart-mark" style={style({ tone: tone ?? (b.index === marked ? "accent" : "neutral") })} />)}</svg>{interactive && <ChartTip label={props.label} points={points} viewBox={[width, plotHeight]} />}</div>
  </Frame>;
}

export interface HBarsProps extends ChartProps {
  /** Labelled counts and optional previous counts, sorted by descending current count. */
  rows: readonly ChartRow[];
  /** Shared scale maximum; otherwise derived from the largest current or previous count. */
  total?: number;
  /** Uses taller tracks and room for paired weighted values. */
  size?: "default" | "lg";
  /** Keeps the rows in the order given (an author's option order, a form's pages) instead of sorting by count. */
  ordered?: boolean;
}
/** Compares labelled counts as horizontal bars with optional previous-value tracks. */
export function HBars({ rows, total, size = "default", ordered = false, width = 320, height = rows.length * 40, format: given, interactive = true, ...props }: HBarsProps) {
  const format = given ?? numberIn(props.lang), m = wordsOf(props.words);
  const bars = horizontalBars(rows, total, ordered);
  const comparison = bars.some(r => r.back != null);
  const weighted = bars.some(r => r.weighted != null);
  const summary = summaryOf(props.label, bars.map(r => r.value), format, m);
  const tips: ChartTipPoint[] = [];
  const tipFor = (row: typeof bars[number], i: number, y: number, h: number) => tips.push({ label: row.label, x: 65, y: y / h * 100, values: [{ label: m.current, value: format(row.value) }, ...(row.back == null ? [] : [{ label: m.previous, value: format(countValue(row.back)) }]), ...(row.weighted == null ? [] : [{ label: m.weighted, value: format(countValue(row.weighted)) }])], hit: { x: 0, y: i / bars.length * 100, width: 100, height: 100 / bars.length } });
  // Under a 420px container the label and value take a line above a bar the full width wide (A4 issue 7).
  const narrow = width < 420;
  const stack = hbarStackLayout(bars.length, width, height, { size, weighted });
  const layout = narrow ? { width: stack.width, height: stack.height } : hbarLayout(bars.map(r => r.label), bars.map(r => r.weighted == null ? format(r.value) : [format(r.value), m.weightedAmount(format(countValue(r.weighted)))].sort((a, b) => textWidth(b, 13) - textWidth(a, 13))[0]!), width, height);
  const plot = narrow ? bars.map((row, i) => {
    const top = i * stack.rowHeight, barY = top + stack.barY;
    tipFor(row, i, barY + stack.bar / 2, stack.height);
    const value = format(row.value);
    return <g key={i}><text x={0} y={top + stack.textY} className="fx-chart-value"><title>{row.label}</title>{fitLabel(row.label, Math.max(24, stack.width - textWidth(value, 13) - 12))}</text><text x={stack.width} y={top + stack.textY} textAnchor="end" className="fx-chart-value fx-chart-direct-label">{value}</text>{row.back != null && <rect x={0} y={barY + stack.bar / 2 - 8} width={row.backFraction * stack.width} height={16} className="fx-chart-back" />}<rect x={0} y={barY} width={row.fraction * stack.width} height={stack.bar} rx={size === "lg" ? 4 : undefined} className={row.weighted == null ? "fx-chart-mark" : "fx-chart-weighted-track"} style={style({ tone: row.tone ?? "accent" })} />{row.weighted != null && <><rect x={0} y={barY} width={row.weightedFraction * stack.width} height={stack.bar} rx={size === "lg" ? 4 : undefined} className="fx-chart-mark fx-chart-weighted" style={style({ tone: row.tone ?? "accent" })} /><text x={stack.width} y={top + stack.pairedY} textAnchor="end" className="fx-chart-paired">{m.weightedAmount(format(countValue(row.weighted)))}</text></>}</g>;
  }) : bars.map((row, i) => {
    const wide = layout as ReturnType<typeof hbarLayout>;
    const y = (i + 0.5) * wide.rowHeight;
    tipFor(row, i, y, wide.height);
    return <g key={i}><text x={0} y={y + 4} className="fx-chart-value"><title>{row.label}</title>{fitLabel(row.label, wide.label)}</text>{row.back != null && <rect x={wide.label + 12} y={y - 8} width={row.backFraction * wide.track} height={16} className="fx-chart-back" />}<rect x={wide.label + 12} y={y - (size === "lg" ? 11 : 4)} width={row.fraction * wide.track} height={size === "lg" ? 22 : 8} rx={size === "lg" ? 4 : undefined} className={row.weighted == null ? "fx-chart-mark" : "fx-chart-weighted-track"} style={style({ tone: row.tone ?? "accent" })} />{row.weighted != null && <rect x={wide.label + 12} y={y - (size === "lg" ? 11 : 4)} width={row.weightedFraction * wide.track} height={size === "lg" ? 22 : 8} rx={size === "lg" ? 4 : undefined} className="fx-chart-mark fx-chart-weighted" style={style({ tone: row.tone ?? "accent" })} />}<text x={wide.width} y={y + (row.weighted == null ? 4 : -3)} textAnchor="end" className="fx-chart-value fx-chart-direct-label">{format(row.value)}{row.weighted != null && <tspan x={wide.width} dy={16} className="fx-chart-paired">{m.weightedAmount(format(countValue(row.weighted)))}</tspan>}</text></g>;
  });
  return <Frame {...props} summary={summary} columns={[comparison ? m.current : m.value, ...(comparison ? [m.previous] : []), ...(weighted ? [m.weighted] : [])]} rows={bars.map(r => ({ label: r.label, values: [format(r.value), ...(comparison ? [r.back == null ? m.notRecorded : format(countValue(r.back))] : []), ...(weighted ? [r.weighted == null ? m.notRecorded : format(countValue(r.weighted))] : [])] }))} legend={comparison && <Legend lang={props.lang} words={props.words} items={[{ label: m.current, tone: "accent" }, { label: m.previous, tone: "neutral" }]} />}>
    <div className="fx-chart-scroll"><div className="fx-chart-plot" data-layout={narrow ? "stacked" : undefined} style={{ width: layout.width, height: layout.height }}><svg width={layout.width} height={layout.height} className="fx-chart-svg" role="img" aria-label={summary}><title>{summary}</title>{plot}</svg>{interactive && <ChartTip label={props.label} points={tips} viewBox={[layout.width, layout.height]} />}</div></div>
  </Frame>;
}

export interface FunnelProps extends ChartProps {
  /** Ordered stage counts, used to show each step as a percentage of its predecessor. */
  steps: readonly ChartRow[];
  /** Adds each stage's share of the first step and the drop to the next step. */
  details?: boolean;
  /** Numbered rungs about 30px high, the count in its bar and the share of the previous step beside it; the last step is the end state, checked and on the diverging pair's positive pole. */
  compact?: boolean;
  /** With `compact`, the words beside the first rung, which has no previous step; defaults to "all". */
  startLabel?: string;
  /** With `compact`, each rung says how many left at that step instead of its share of the previous one: the end of
   * its bar is hatched for them in the bar's own colour and a chip counts them ("14 left"), the step most left at in
   * ink, never a status colour; the end rung's chip is its share of the first step. */
  dropOff?: boolean;
}
/** Shows ordered stage counts and the percentage retained from each preceding stage. */
export function Funnel({ steps, details = false, compact = false, startLabel, dropOff = false, width: requested, height, format: given, interactive = true, ...props }: FunnelProps) {
  const format = given ?? numberIn(props.lang), percent = percentIn(props.lang), m = wordsOf(props.words);
  const width = requested ?? 320;
  const rows = funnelSteps(steps);
  const summary = summaryOf(props.label, rows.map(r => r.value), format, m);
  // Drop-off counts who left at each step (the step's drop to the next), so the last step, which nobody leaves, has none.
  const drop = compact && dropOff && rows.length > 1;
  const most = Math.max(0, ...rows.slice(0, -1).map(r => r.dropNext ?? 0));
  if (compact) return <Frame {...props} className={cx("fx-chart-fill", props.className)} summary={summary} columns={drop ? [m.count, m.leftHere, m.shareOfFirst] : [m.count, m.shareOfPrevious]} rows={rows.map(r => ({ label: r.label, values: drop ? [format(r.value), r.dropNext == null ? m.finalStep : format(r.dropNext), r.initialPercent == null ? m.notApplicable : percent(r.initialPercent)] : [format(r.value), r.previousPercent == null ? m.notApplicable : percent(r.previousPercent)] }))}>
    <ol className="fx-chart-funnel-compact" style={requested ? { width: requested } : undefined}>{rows.map((row, i) => {
      const end = rows.length > 1 && i === rows.length - 1;
      const share = i === 0 ? startLabel ?? m.startLabel : row.previousPercent == null ? "" : m.ofPrevious(percent(row.previousPercent));
      const tone = style({ tone: row.tone ?? (end ? "diverging-5" : "accent") });
      if (drop) {
        const left = end ? 0 : row.dropNext ?? 0, peak = left > 0 && left === most;
        const chip = end ? (row.initialPercent == null ? "" : percent(row.initialPercent)) : m.left(format(left));
        const facts = end ? (row.initialPercent == null ? [] : [m.ofFirst(percent(row.initialPercent))]) : [m.left(format(left)), ...(peak ? [m.mostLeftSaid] : [])];
        return <li key={i} className="fx-chart-rung" data-end={end || undefined} data-peak={peak || undefined}>
          <span className="fx-chart-step" aria-hidden="true">{end ? <Icon name="check" size={12} /> : i + 1}</span>
          <span className="fx-chart-rung-label" title={row.label}>{row.label}</span>
          <span className="fx-chart-rung-track" role="img" aria-label={m.stepSaid(row.label, format(row.value), facts)}><span className="fx-chart-rung-bar" data-zero={row.value === 0 || undefined} style={{ width: `${(row.fraction - (end ? 0 : row.dropNextFraction)) * 100}%`, ...tone }}>{format(row.value)}</span>{left > 0 && <span className="fx-chart-rung-lost" style={{ width: `${row.dropNextFraction * 100}%`, ...tone }} />}</span>
          {/* Chip's own classes: Charts render on the server and stay clear of controls.tsx's client widgets. */}
          <span className="fx-chart-rung-share">{chip && <span className="fx-chip fx-chip-quiet fx-chip-sm">{chip}</span>}</span>
        </li>;
      }
      return <li key={i} className="fx-chart-rung" data-end={end || undefined}>
        <span className="fx-chart-step" aria-hidden="true">{end ? <Icon name="check" size={12} /> : i + 1}</span>
        <span className="fx-chart-rung-label" title={row.label}>{row.label}</span>
        <span className="fx-chart-rung-track" role="img" aria-label={m.stepSaid(row.label, format(row.value), share ? [share] : [])}><span className="fx-chart-rung-bar" data-zero={row.value === 0 || undefined} style={{ width: `${row.fraction * 100}%`, ...tone }}>{format(row.value)}</span></span>
        <span className="fx-chart-rung-share">{share}</span>
      </li>;
    })}</ol>
  </Frame>;
  return <Frame {...props} summary={summary} columns={[m.count, m.shareOfPrevious, ...(details ? [m.shareOfFirst, m.dropToNext, m.dropShare] : [])]} rows={rows.map(r => ({ label: r.label, values: [format(r.value), r.previousPercent == null ? m.notApplicable : percent(r.previousPercent), ...(details ? [r.initialPercent == null ? m.notApplicable : percent(r.initialPercent), r.dropNext == null ? m.finalStep : format(r.dropNext), r.dropPercent == null ? m.notApplicable : percent(r.dropPercent)] : [])] }))}>
    <div className="fx-chart-scroll"><div className={details ? "fx-chart-funnel fx-chart-funnel-detailed" : "fx-chart-funnel"} style={{ width, minHeight: height }}>{rows.map((row, i) => <div className="fx-chart-funnel-row" key={i}><div className="fx-chart-row-head"><span>{row.label}{row.peak && <span className="fx-chart-peak">{m.peak}</span>}</span><strong>{format(row.value)}</strong><span>{row.previousPercent == null ? "" : m.ofPrevious(percent(row.previousPercent))}</span></div><div className="fx-chart-plot fx-chart-htrack"><svg width={width} height={24} className="fx-chart-svg" role="img" aria-label={m.stepSaid(row.label, format(row.value), [...(row.peak ? [m.peakSaid] : []), ...(row.previousPercent == null ? [] : [m.ofPrevious(percent(row.previousPercent))]), ...(details ? [row.initialPercent == null ? m.noInitialCount : m.ofFirst(percent(row.initialPercent)), row.dropNext == null ? m.finalStepSaid : m.dropToNextStep(format(row.dropNext))] : [])])}><rect x={0} y={4} width={(details ? Math.max(0, row.fraction - row.dropNextFraction) : row.fraction) * width} height={16} className="fx-chart-mark" style={style({ tone: "accent" })} /><rect x={(details ? Math.max(0, row.fraction - row.dropNextFraction) : row.fraction) * width} y={4} width={(details ? row.dropNextFraction : row.lostFraction) * width} height={16} className="fx-chart-lost"><title>{details ? m.dropToNextStep(format(row.dropNext ?? 0)) : m.lostSincePrevious(format(row.lostFraction * Math.max(...rows.map(r => r.value))))}</title></rect></svg></div>{details && <div className="fx-chart-funnel-detail"><span>{row.initialPercent == null ? m.noInitialCount : m.ofFirst(percent(row.initialPercent))}</span>{row.dropNext != null && <span>{row.dropPercent == null ? m.dropToNextStep(format(row.dropNext)) : m.withShare(m.dropToNextStep(format(row.dropNext)), percent(row.dropPercent))}</span>}</div>}</div>)}{interactive && <ChartTip label={props.label} points={rows.map((row, i) => ({ label: row.label, x: 65, y: (i + 0.5) / rows.length * 100, values: [{ label: m.count, value: format(row.value) }, { label: m.ofPreviousLabel, value: row.previousPercent == null ? m.notApplicable : percent(row.previousPercent) }, ...(details ? [{ label: m.ofFirstLabel, value: row.initialPercent == null ? m.notApplicable : percent(row.initialPercent) }, { label: m.dropToNext, value: row.dropNext == null ? m.finalStep : row.dropPercent == null ? format(row.dropNext) : m.withShare(format(row.dropNext), percent(row.dropPercent)) }] : [])], hit: { x: 0, y: i / rows.length * 100, width: 100, height: 100 / rows.length } }))} />}</div></div>
  </Frame>;
}

export interface PartsBarProps extends ChartProps {
  /** Parts of the whole; excess parts are folded into Other. */
  parts: readonly ChartPart[];
  /** Bar thickness register; defaults to "default". */
  size?: "xs" | "sm" | "default";
  /** Shows the part labels and shares below the bar; defaults to true. */
  showLegend?: boolean;
  /** Sorts largest first while retaining each part's original category hue. */
  ranked?: boolean;
}
/** Shows parts of a whole in one segmented bar with an optional legend. */
export function PartsBar({ parts: suppliedParts, width = 240, height, size = "default", showLegend = true, ranked = false, format: given, interactive = true, ...props }: PartsBarProps) {
  const format = given ?? numberIn(props.lang), percent = percentIn(props.lang), m = wordsOf(props.words);
  const plotHeight = height ?? (size === "xs" ? 6 : size === "sm" ? 8 : 14);
  const parts = ranked ? rankedParts(suppliedParts, m.other) : foldParts(suppliedParts, m.other);
  const shape = partsShape(parts.map(p => p.value));
  const summary = m.partsSummary(props.label, parts.map((p, i) => ({ label: p.label, value: format(shape[i]!.value), percent: percent(shape[i]!.percent) })));
  return <Frame {...props} summary={summary} columns={[m.value, m.share]} rows={parts.map((p, i) => ({ label: p.label, values: [format(shape[i]!.value), percent(shape[i]!.percent)] }))}>
    <div className="fx-chart-plot fx-chart-parts" data-size={size} style={{ width, height: plotHeight }}><svg width={width} height={plotHeight} className="fx-chart-svg" role="img" aria-label={summary}><title>{summary}</title>{parts.map((p, i) => <g key={i}><rect x={shape[i]!.offset * width} width={Math.max(0, shape[i]!.fraction * width - (shape.slice(i + 1).some(s => s.value > 0) ? Math.min(2, shape[i]!.fraction * width / 2) : 0))} height={plotHeight} className="fx-chart-mark" style={style(p, i)} /></g>)}</svg>{interactive && <ChartTip label={props.label} points={parts.map((p, i) => ({ label: p.label, x: (shape[i]!.offset + shape[i]!.fraction / 2) * 100, y: 50, values: [{ label: m.value, value: format(shape[i]!.value) }, { label: m.share, value: percent(shape[i]!.percent) }], hit: { x: shape[i]!.offset * 100, y: 0, width: shape[i]!.fraction * 100, height: 100 } }))} viewBox={[width, plotHeight]} />}</div>
    {parts.length <= 4 && size === "default" && <div className="fx-chart-part-labels" style={{ width }} aria-hidden="true">{parts.map((part, i) => <span key={i} style={{ width: `${shape[i]!.fraction * 100}%` }} title={m.reading(part.label, format(shape[i]!.value))}>{shape[i]!.fraction >= 0.12 ? part.label : ""}</span>)}</div>}
    {showLegend && <Legend lang={props.lang} words={props.words} items={parts.map((p, i) => ({ ...p, value: shape[i]!.value, percent: shape[i]!.percent }))} format={format} />}
  </Frame>;
}

export interface DivergingBarsProps extends ChartProps {
  /** Answer categories from most negative to most positive; an odd count puts neutral in the middle, split across the centre. */
  categories: readonly string[];
  /** One row per question, its counts in category order. */
  rows: readonly ChartAnswers[];
  /** Shows each row's net (positive minus negative, neutral left out) at its end; defaults to true. */
  net?: boolean;
}
/** Stacked answer shares centred on neutral (a satisfaction matrix), on the diverging pair, never the status tones. */
export function DivergingBars({ categories, rows, net = true, width, format: given, interactive: _interactive, ...props }: DivergingBarsProps) {
  const format = given ?? numberIn(props.lang), percent = percentIn(props.lang), signed = percentIn(props.lang, true), m = wordsOf(props.words);
  const shape = divergingRows(rows, categories.length, percent);
  const summary = m.divergingSummary(props.label, rows.length, categories, net ? shape.rows.map(r => ({ label: r.label, net: signed(r.net) })) : undefined);
  return <Frame {...props} className={cx("fx-chart-fill", props.className)} summary={summary} columns={[...categories, ...(net ? [m.net] : [])]} rows={shape.rows.map(row => ({ label: row.label, values: [...row.segments.map(seg => m.withShare(format(seg.value), percent(seg.percent))), ...(net ? [signed(row.net)] : [])] }))} legend={<Legend lang={props.lang} words={props.words} items={categories.map((label, i) => ({ label, tone: `diverging-${divergingStep(i, categories.length)}` as ChartTone }))} />}>
    <div className="fx-chart-diverge" data-net={net || undefined} style={width ? { width } : undefined}>
      {shape.rows.map((row, i) => <div key={i} className="fx-chart-diverge-row">
        <span className="fx-chart-diverge-label" title={row.label}>{row.label}</span>
        <span className="fx-chart-diverge-track" role="img" aria-label={m.divergingRow(row.label, row.segments.map((seg, j) => ({ category: categories[j] ?? "", percent: percent(seg.percent) })), net ? signed(row.net) : undefined)}>
          {row.segments.map((seg, j) => seg.value > 0 && <span key={j} className="fx-chart-diverge-part" title={m.reading(categories[j] ?? "", m.withShare(format(seg.value), percent(seg.percent)))} style={{ left: `${seg.left * 100}%`, width: `${seg.width * 100}%`, ...style({ tone: `diverging-${seg.step}` as ChartTone }) }}>{seg.percent > 0 && <span>{percent(seg.percent)}</span>}</span>)}
          <i className="fx-chart-diverge-centre" aria-hidden="true" style={{ left: `${shape.centre * 100}%` }} />
        </span>
        {net && <strong className="fx-chart-diverge-net">{signed(row.net)}</strong>}
      </div>)}
      <div className="fx-chart-diverge-row fx-chart-diverge-axis" aria-hidden="true"><span /><span className="fx-chart-diverge-ticks">{shape.ticks.map(tick => <span key={tick.at} data-major={tick.major || undefined} style={{ left: `${tick.at * 100}%` }}>{tick.label}</span>)}</span>{net && <span className="fx-chart-diverge-net">{m.net}</span>}</div>
    </div>
  </Frame>;
}

export interface RankedBarsProps extends ChartProps {
  /** Rank names, first to last ("Ranked 1st", "2nd", "3rd", "4th"). */
  ranks: readonly string[];
  /** One row per option, how many put it at each rank; drawn by mean rank, most important first. */
  rows: readonly ChartAnswers[];
}
/** Rankings as numbered rows of stacked rank shares on the sequential ramp, each with its mean rank. */
export function RankedBars({ ranks, rows, width, format: given, interactive: _interactive, ...props }: RankedBarsProps) {
  const format = given ?? numberIn(props.lang), m = wordsOf(props.words);
  const ranked = rankedRows(rows, ranks.length);
  // toFixed rounds exactly as before; the locale only writes the digits and the decimal sign.
  const tenths = new Intl.NumberFormat(props.lang || HOUSE_LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const mean = (value: number | null) => value == null ? m.noRankings : tenths.format(Number(value.toFixed(1)));
  const summary = m.rankedSummary(props.label, ranked.map((row, i) => ({ place: i + 1, label: row.label, mean: mean(row.mean) })));
  return <Frame {...props} className={cx("fx-chart-fill", props.className)} summary={summary} columns={[...ranks, m.meanRank]} rows={ranked.map(row => ({ label: row.label, values: [...row.values.map(format), mean(row.mean)] }))} legend={<Legend lang={props.lang} words={props.words} items={ranks.map((label, i) => ({ label, tone: `sequential-${rankStep(i, ranks.length)}` as ChartTone }))} />}>
    <ol className="fx-chart-ranked" style={width ? { width } : undefined}>{ranked.map((row, i) => <li key={row.label} className="fx-chart-ranked-row">
      <span className="fx-chart-step" aria-hidden="true">{i + 1}</span>
      <span className="fx-chart-ranked-label" title={row.label}>{row.label}</span>
      <span className="fx-chart-ranked-track" role="img" aria-label={m.rankedRow(row.label, row.values.map((v, j) => ({ rank: ranks[j] ?? "", value: format(v) })))}>{row.shares.map((share, j) => share > 0 && <span key={j} className="fx-chart-ranked-part" title={m.reading(ranks[j] ?? "", format(row.values[j]!))} style={{ width: `${share * 100}%`, ...style({ tone: `sequential-${rankStep(j, ranks.length)}` as ChartTone }) }} />)}</span>
      <span className="fx-chart-ranked-mean">{m.mean} <strong>{mean(row.mean)}</strong></span>
    </li>)}</ol>
  </Frame>;
}

function Grid({ layout, ticks, max, labels, positions, dense = false, compact }: { layout: PlotLayout; ticks: readonly number[]; max: number; labels: readonly string[]; positions?: readonly number[]; dense?: boolean; compact: ValueFormat }) {
  const { left, right, bottom, py, px, text } = layout;
  const slot = (right - left) / Math.max(1, labels.length);
  const stride = Math.max(1, Math.ceil(Math.max(dense ? 0 : 48, ...labels.map(label => textWidth(label) + 12)) / slot));
  return <g className="fx-chart-axis">{ticks.map(t => <g key={t}><line x1={left} x2={right} y1={py(100 - t / max * 100)} y2={py(100 - t / max * 100)} className="fx-chart-grid" /><text style={{ fontSize: text.tick }} x={left - 8} y={py(100 - t / max * 100) + 4} textAnchor="end">{compact(t)}</text></g>)}{labels.map((label, i) => i % stride === 0 && <text key={i} style={{ fontSize: text.label }} x={px(positions?.[i] ?? (i + 0.5) / labels.length * 100)} y={bottom + 24} textAnchor="middle"><title>{label}</title>{fitLabel(label, Math.max(slot * stride - 12, 24))}</text>)}</g>;
}
function Plot({ layout, summary, children, tips, crosshair, now, m }: { layout: PlotLayout; summary: string; children: ReactNode; tips?: readonly ChartTipPoint[]; crosshair?: boolean; now?: { left: number; label: string }; m: ChartsMessages }) {
  const { width, height, left, right, top, bottom } = layout;
  return <div className="fx-chart-scroll" role="region" aria-label={m.plotRegion} tabIndex={0}><div className="fx-chart-plot fx-chart-full" style={{ width, height }}><svg width={width} height={height} className="fx-chart-svg" role="img" aria-label={summary}><title>{summary}</title>{children}</svg>{now && <div className="fx-chart-now" style={{ left, right: width - right, top, bottom: height - bottom }}><NowLine left={`${now.left}%`} label={now.label} align={now.left < 20 ? "start" : now.left > 80 ? "end" : "middle"} /></div>}{tips && <ChartTip label={summary} points={tips} viewBox={[width, height]} plotBounds={{ top, bottom: height - bottom }} mode={crosshair ? "crosshair" : "marks"} />}</div></div>;
}
/** Rounded data end, square baseline. Never an SVG rect rounded at both ends. */
function columnPath(x: number, y: number, width: number, height: number) { const r = Math.min(4, width / 2, height); return `M${x} ${y + height} V${y + r} Q${x} ${y} ${x + r} ${y} H${x + width - r} Q${x + width} ${y} ${x + width} ${y + r} V${y + height} Z`; }

function Bands({ bands, count, layout, positions }: { bands: readonly ChartBand[]; count: number; layout: PlotLayout; positions?: readonly number[] }) {
  return <>{chartBands(bands, count, positions).map((band, i) => <rect key={i} x={layout.px(band.start)} y={layout.top} width={layout.px(band.end) - layout.px(band.start)} height={layout.bottom - layout.top} className="fx-chart-band">{band.label && <title>{band.label}</title>}</rect>)}</>;
}

export interface BarChartProps extends ChartProps {
  /** Count series with values aligned to categories; more than five use a table. */
  series: readonly ChartSeries[];
  /** Horizontal axis labels, one per value in each series. */
  categories: readonly string[];
  /** Stacks series within each category instead of grouping them; defaults to false. */
  stacked?: boolean;
  /** Shaded background ranges, using inclusive category indices. */
  bands?: readonly ChartBand[];
  /** Diverging category groups with labelled brackets and optional group totals. */
  groups?: readonly DistributionGroup[];
  /** Adds a moving average of totals; true uses seven buckets, a number sets the window. */
  average?: boolean | number | {
  /** Number of data buckets used by the moving average. */
  window: number;
  /** Starts the line only once a complete window exists. */
  fullWindow?: boolean;
  /** Custom label for the moving average; otherwise derived from the window. */
  label?: string;
}
  /** The present, in category units from the plot's left edge: 3 is the start of the fourth category, 3.5 its middle. Drawn as the suite's "now" marker (canon 7.7), as LineChart draws it; omitted draws none. */
  now?: number;
  /** Label for the present marker; defaults to "Now". */
  nowLabel?: string;
  /** Whole-number gridlines only, for values that are counts (no 0.5 conversation); defaults to false. */
  integer?: boolean; }
/** Plots grouped or stacked count series with an optional moving average of totals. */
export function BarChart({ width = 600, height = 280, series, categories, stacked = false, average = false, bands, groups, now, nowLabel, integer = false, format: given, interactive = true, ...props }: BarChartProps) {
  const format = given ?? numberIn(props.lang), compact = compactIn(props.lang), m = wordsOf(props.words);
  const clean = series.map(s => ({ ...s, values: categories.map((_, i) => countValue(s.values[i] ?? 0)) }));
  const totals = categories.map((_, i) => clean.reduce((sum, s) => sum + s.values[i]!, 0));
  const ticks = niceTicks(Math.max(0, ...(stacked ? totals : clean.flatMap(s => s.values))), 4, integer);
  const max = ticks.at(-1)!;
  const averageWindow = typeof average === "object" ? average.window : typeof average === "number" ? average : 7;
  const avg = average ? movingAverage(totals, averageWindow) : [];
  // The average is of the daily total, so grouped charts share that total's ceiling too.
  const actualTicks = avg.length ? niceTicks(Math.max(max, ...avg), 4, integer) : ticks;
  const ceiling = actualTicks.at(-1)!;
  const averageStart = typeof average === "object" && average.fullWindow ? Math.max(0, Math.floor(averageWindow) - 1) : 0;
  const averageLabel = typeof average === "object" && average.label ? average.label : m.movingAverage(averageWindow);
  const summary = m.barSummary(props.label, categories.length, series.map(s => s.label), stacked);
  if (series.length > 5) return <SeriesTable {...props} series={series} categories={categories} format={format} />;
  const layout = plotLayout(width, height - (groups?.length ? 44 : 0), [...(clean.length > 1 ? clean.map(s => format(s.values.at(-1) ?? 0)) : []), ...(avg.length ? [format(avg.at(-1)!)] : [])], actualTicks.map(compact));
  if (groups?.length) layout.height += 44;
  const distribution = chartBands(groups ?? [], categories.length).map(group => ({ ...group, value: group.value ?? totals.slice(group.from, group.to + 1).reduce((sum, n) => sum + n, 0) }));
  const { width: W, height: H, left: LEFT, right: RIGHT, top: TOP, bottom: BOTTOM } = layout;
  const ends: { x: number; y: number; label: string; value: number }[] = [];
  const tips: ChartTipPoint[] = [];
  const slot = (RIGHT - LEFT) / Math.max(1, categories.length);
  const barWidth = Math.min(24, (slot * 0.76) / (stacked ? 1 : Math.max(1, series.length)));
  const marks = categories.flatMap((category, i) => {
    let base = 0;
    return clean.map((s, j) => {
      const value = s.values[i]!, height = value / ceiling * (BOTTOM - TOP);
      const x = LEFT + slot * (i + 0.5) - (stacked ? barWidth / 2 : barWidth * clean.length / 2) + (stacked ? 0 : j * barWidth);
      const y = BOTTOM - (base + value) / ceiling * (BOTTOM - TOP);
      if (stacked) base += value;
      if (i === categories.length - 1) ends.push({ x: x + barWidth / 2, y: stacked ? y + height / 2 : y, label: s.label, value });
      tips.push({ label: category, x: (x + barWidth / 2) / W * 100, y: y / H * 100, values: [{ label: s.label, value: format(value) }, ...(average ? [{ label: averageLabel, value: i < averageStart ? m.notAvailable : format(avg[i]!) }] : [])], hit: { x: x / W * 100, y: y / H * 100, width: barWidth / W * 100, height: Math.max(height, 24) / H * 100 } });
      const drawnHeight = stacked && base < totals[i]! ? Math.max(0, height - 2) : height;
      return <g key={`${i}-${j}`}><path d={columnPath(x, y + height - drawnHeight, Math.max(1, barWidth - (stacked ? 0 : 2)), drawnHeight)} className="fx-chart-mark" style={style(distribution.find(group => i >= group.from && i <= group.to) ?? s, j)} />{value > 0 && clean.length === 1 && (categories.length <= 12 || value === Math.max(...s.values)) && <text className="fx-chart-value fx-chart-direct-label" x={x + barWidth / 2} y={y - 6} textAnchor="middle">{format(value)}</text>}</g>;
    });
  });
  const endLabels = labelPositions(ends.map(end => end.y), TOP + 12, BOTTOM - 8);
  // With `now` short of the last column, that column has not happened yet: its values are not where the series ended.
  // Nor does an empty last column (a closed evening) end anything: its labels would be a stack of zeros at the baseline.
  const lastHappened = (now == null || now >= categories.length - 1) && ends.some(end => end.value !== 0);
  const averagePoints = avg.map((value, i) => `${LEFT + slot * (i + 0.5)} ${BOTTOM - value / ceiling * (BOTTOM - TOP)}`).slice(averageStart);
  // A line needs two points: with no more readings than the window there is no average to draw, label or key (A4 issue 10).
  const drawAverage = averagePoints.length >= 2;
  return <Frame {...props} summary={summary} columns={[...series.map(s => s.label), ...(average ? [averageLabel] : []), ...(groups?.length ? [m.group, m.groupTotal] : []), ...(bands?.length ? [m.band] : [])]} rows={series.length ? categories.map((label, i) => ({ label, values: [...clean.map(s => format(s.values[i]!)), ...(average ? [i < averageStart ? m.notAvailable : format(avg[i]!)] : []), ...(groups?.length ? [distribution.find(group => i >= group.from && i <= group.to)?.label ?? "", distribution.some(group => i >= group.from && i <= group.to) ? format(distribution.find(group => i >= group.from && i <= group.to)!.value) : ""] : []), ...(bands?.length ? [chartBands(bands, categories.length).filter(band => i >= band.from && i <= band.to).map(band => band.label ?? m.shadedRange).join(", ")] : [])] })) : []} legend={(series.length > 1 || drawAverage) && <Legend lang={props.lang} words={props.words} items={[...series, ...(drawAverage ? [{ label: averageLabel, tone: "neutral" as const, line: true, dashed: true }] : [])]} />}>
    <Plot layout={layout} summary={summary} tips={interactive ? tips : undefined} now={now != null && categories.length && now >= 0 && now <= categories.length ? { left: now / categories.length * 100, label: nowLabel ?? m.now } : undefined} m={m}>{bands && <Bands bands={bands} count={categories.length} layout={layout} />}<Grid layout={layout} ticks={actualTicks} max={ceiling} labels={categories} dense={!!groups?.length} compact={compact} />{marks}{distribution.map((group, i) => { const x1 = layout.px(group.start) + 2, x2 = layout.px(group.end) - 2; const value = group.value; return <g key={i} style={style(group)}><path d={`M${x1} ${BOTTOM + 30} v4 H${x2} v-4`} className="fx-chart-bracket" /><text x={(x1 + x2) / 2} y={BOTTOM + 49} textAnchor="middle" className="fx-chart-axis"><title>{group.label}</title>{fitLabel(group.label, x2 - x1)}</text><text x={(x1 + x2) / 2} y={BOTTOM + 65} textAnchor="middle" className="fx-chart-value">{format(value)}</text></g>; })}{drawAverage && <><path d={`M${averagePoints.join(" L")}`} className="fx-chart-line fx-chart-average" /><text x={RIGHT + 8} y={clean.length === 1 ? BOTTOM - avg.at(-1)! / ceiling * (BOTTOM - TOP) + 4 : TOP + 12} className="fx-chart-value fx-chart-direct-label"><title>{averageLabel}</title>{format(avg.at(-1)!)}</text></>}{clean.length > 1 && clean.length <= 4 && lastHappened && <g>{ends.map((end, j) => <g key={j}><path d={`M${end.x + 4} ${end.y} L${RIGHT + 14} ${endLabels[j]}`} className="fx-chart-leader" /><text className="fx-chart-value fx-chart-direct-label" x={RIGHT + 18} y={endLabels[j]! + 4}><title>{`${end.label}: ${format(end.value)}`}</title>{format(end.value)}</text></g>)}</g>}</Plot>
  </Frame>;
}

function SeriesTable({ series, categories, format: given, ...props }: ChartProps & { series: readonly ChartSeries[]; categories: readonly string[] }) {
  const format = given ?? numberIn(props.lang), m = wordsOf(props.words);
  const summary = m.seriesTableSummary(props.label, series.length);
  return <Frame {...props} tableView="open" summary={summary} columns={series.map(s => s.label)} rows={categories.map((label, i) => ({ label, values: series.map(s => format(countValue(s.values[i] ?? 0))) }))}><div role="img" aria-label={summary} className="fx-chart-empty">{m.tooManySeries}</div></Frame>;
}

export interface LineChartProps extends ChartProps {
  /** Count series aligned to x; more than five use a table. */
  series: readonly ChartSeries[];
  /** Ordered horizontal positions, as numeric coordinates or display labels. */
  x: readonly (string | number)[];
  /** Position of the present marker in the numeric x domain. */
  now?: number;
  /** Label for the present marker; defaults to "Now". */
  nowLabel?: string;
  /** Formats horizontal positions; defaults to String. */
  xFormat?: (value: string | number) => string;
  /** Shaded background ranges, using inclusive point indices. */
  bands?: readonly ChartBand[];
  /** Dashed moving average of totals, matching the column chart option. */
  average?: BarChartProps["average"];
}
function Trend({ width = 600, height = 280, series, x, now, nowLabel, xFormat = String, format: given, interactive = true, area = false, bands, average = false, ...props }: LineChartProps & { area?: boolean }) {
  const format = given ?? numberIn(props.lang), compact = compactIn(props.lang), m = wordsOf(props.words);
  const labels = x.map(xFormat);
  if (series.length > 5) return <SeriesTable {...props} series={series} categories={labels} format={format} />;
  const values = series.map(s => ({ ...s, values: x.map((_, i) => countValue(s.values[i] ?? 0)) }));
  const averageWindow = typeof average === "object" ? average.window : typeof average === "number" ? average : 7;
  const averageStart = typeof average === "object" && average.fullWindow ? Math.max(0, Math.floor(averageWindow) - 1) : 0;
  const averageLabel = typeof average === "object" && average.label ? average.label : m.movingAverage(averageWindow);
  const avg = average ? movingAverage(x.map((_, i) => values.reduce((sum, s) => sum + s.values[i]!, 0)), averageWindow) : [];
  const ticks = niceTicks(Math.max(0, ...values.flatMap(s => s.values), ...avg));
  const ceiling = ticks.at(-1)!;
  const time = x.every(v => typeof v === "number" && Number.isFinite(v)) ? x as readonly number[] : undefined;
  const layout = plotLayout(width, height, values.map(s => format(s.values.at(-1) ?? 0)), ticks.map(compact));
  const { width: W, height: H, right: RIGHT, top: TOP, bottom: BOTTOM, px, py } = layout;
  const shapes = values.map(s => lineShape(s.values, ceiling, time));
  const ends = labelPositions(shapes.map(s => py(s.points.at(-1)?.y ?? 100)), TOP + 8, BOTTOM - 8);
  const summary = m.trendSummary(props.label, series.map(s => summaryOf(s.label, s.values, format, m)));
  const tips = x.map((_, i) => ({ label: labels[i]!, x: px(shapes[0]?.points[i]?.x ?? 0) / W * 100, y: 50, values: [...values.map(s => ({ label: s.label, value: format(s.values[i]!) })), ...(average ? [{ label: averageLabel, value: i < averageStart ? m.notAvailable : format(avg[i]!) }] : [])] }));
  const first = time?.[0], last = time?.at(-1);
  const nowPosition = now != null && first != null && last != null && now >= first && now <= last ? (last === first ? 50 : (now - first) / (last - first) * 100) : undefined;
  return <Frame {...props} summary={summary} columns={[...series.map(s => s.label), ...(average ? [averageLabel] : []), ...(bands?.length ? [m.band] : [])]} rows={series.length ? labels.map((label, i) => ({ label, values: [...values.map(s => format(s.values[i]!)), ...(average ? [i < averageStart ? m.notAvailable : format(avg[i]!)] : []), ...(bands?.length ? [chartBands(bands, x.length).filter(band => i >= band.from && i <= band.to).map(band => band.label ?? m.shadedRange).join(", ")] : [])] })) : []} legend={series.length > 0 && <Legend lang={props.lang} words={props.words} items={[...series.map(s => ({ ...s, line: true })), ...(average ? [{ label: averageLabel, tone: "neutral" as const, line: true, dashed: true }] : [])]} />}>
    <Plot layout={layout} summary={summary} tips={interactive ? tips : undefined} crosshair now={nowPosition == null ? undefined : { left: nowPosition, label: nowLabel ?? m.now }} m={m}>{bands && <Bands bands={bands} count={x.length} layout={layout} positions={shapes[0]?.points.map(p => p.x)} />}<Grid layout={layout} ticks={ticks} max={ceiling} labels={labels} positions={shapes[0]?.points.map(p => p.x)} compact={compact} />{shapes.map((shape, i) => {
      const path = shape.points.map((p, j) => `${j ? "L" : "M"}${px(p.x)} ${py(p.y)}`).join(" ");
      const end = shape.points.at(-1);
      return <g key={i} style={style(series[i]!, i)}>{area && shape.points.length > 1 && end && <path d={`${path} L${px(end.x)} ${BOTTOM} L${px(shape.points[0]!.x)} ${BOTTOM} Z`} className="fx-chart-area" />}{shape.points.length > 1 && <path d={path} className="fx-chart-line" strokeDasharray={i === 0 ? undefined : `${8 - Math.min(i, 4)} ${3 + i}`} />}{end && <circle cx={px(end.x)} cy={py(end.y)} r={4} className="fx-chart-dot" />}{end && series.length <= 4 && <><path d={`M${px(end.x) + 6} ${py(end.y)} L${RIGHT + 14} ${ends[i]}`} className="fx-chart-leader" /><text x={RIGHT + 18} y={ends[i]! + 4} className="fx-chart-value fx-chart-direct-label"><title>{`${series[i]!.label}: ${format(end.value)}`}</title>{format(end.value)}</text></>}</g>;
    })}{avg.length > averageStart && <path d={lineShape(avg, ceiling, time).points.slice(averageStart).map((p, i) => `${i ? "L" : "M"}${px(p.x)} ${py(p.y)}`).join(" ")} className="fx-chart-line fx-chart-average" />}</Plot>
  </Frame>;
}
/** Plots count series as lines with optional present-time annotation and data-table fallback. */
export function LineChart(props: LineChartProps) { return <Trend {...props} />; }
/** Plots count series as filled areas with optional present-time annotation and data-table fallback. */
export function AreaChart(props: LineChartProps) { return <Trend {...props} area />; }

export interface DonutProps extends ChartProps {
  /** Parts of the whole; excess parts are folded into Other. */
  parts: readonly ChartPart[];
  /** Name of the total displayed at the centre; defaults to "Total". */
  totalLabel?: string;
  /** Moves direct values outside the ring; omitted preserves legacy in-ring tags. */
  valueTags?: "outside";
}
/** Shows parts of a whole around a labelled total with a shared legend and data table. */
export function Donut({ width = 240, height = 240, parts, totalLabel: givenTotal, valueTags, format: given, interactive = true, ...props }: DonutProps) {
  const format = given ?? numberIn(props.lang), compact = compactIn(props.lang), percent = percentIn(props.lang), m = wordsOf(props.words);
  const totalLabel = givenTotal ?? m.total;
  const tags = valueTags === "outside" ? donutTags(parts, width, height, format, m.other) : [];
  const arcs = valueTags === "outside" ? tags : donutShape(parts, width, height, undefined, m.other);
  const total = arcs.reduce((sum, a) => sum + a.value, 0);
  const summary = m.donutSummary(props.label, totalLabel, format(total), arcs.map(a => ({ label: a.label, value: format(a.value), percent: percent(a.percent) })));
  return <Frame {...props} summary={summary} columns={[m.value, m.share]} rows={arcs.map(a => ({ label: a.label, values: [format(a.value), percent(a.percent)] }))}>
    <div className="fx-chart-donut-layout"><div className="fx-chart-plot fx-chart-donut" style={{ width, height }}><svg width={width} height={height} className="fx-chart-svg" role="img" aria-label={summary}><title>{summary}</title><circle cx={width / 2} cy={height / 2} r={valueTags === "outside" ? Math.max(4, (arcs[0]?.outer ?? Math.min(width, height) / 2 - 20) - 12) : Math.max(4, Math.min(width, height) / 2 - 32)} className="fx-chart-ring-track" />{arcs.map((arc, i) => <path key={i} d={arc.path} className="fx-chart-mark" style={style(arc, i)} />)}{valueTags === "outside" ? tags.filter(arc => arc.value > 0 && arc.showTag).map((arc, i) => <g key={i} className="fx-chart-direct-label"><path d={`M${arc.x} ${arc.y} L${arc.right ? arc.boxX : arc.boxX + arc.boxWidth} ${arc.boxY + 10}`} className="fx-chart-leader" /><rect x={arc.boxX} y={arc.boxY} width={arc.boxWidth} height={20} rx={3} className="fx-chart-cell-paper" /><text x={arc.boxX + arc.boxWidth / 2} y={arc.boxY + 14} textAnchor="middle" className="fx-chart-value fx-chart-direct-label"><title>{arc.label}</title>{format(arc.value)}</text></g>) : arcs.length <= 4 && arcs.filter(arc => arc.fraction >= 0.12).map((arc, i) => <g key={i} className="fx-chart-direct-label"><rect x={arc.x - textWidth(format(arc.value), 13) / 2 - 4} y={arc.y - 10} width={textWidth(format(arc.value), 13) + 8} height={20} rx={3} className="fx-chart-cell-paper" /><text x={arc.x} y={arc.y + 4} textAnchor="middle" className="fx-chart-value fx-chart-direct-label"><title>{arc.label}</title>{format(arc.value)}</text></g>)}</svg><span className="fx-chart-donut-total" aria-hidden="true"><strong title={format(total)}>{compact(total)}</strong><span>{totalLabel}</span></span>{interactive && <ChartTip label={props.label} viewBox={[width, height]} points={arcs.filter(a => a.value > 0).map(a => ({ label: a.label, x: a.x / width * 100, y: a.y / height * 100, path: a.path, values: [{ label: m.value, value: format(a.value) }, { label: m.share, value: percent(a.percent) }] }))} />}</div><Legend lang={props.lang} words={props.words} items={arcs} format={format} /></div>
  </Frame>;
}

/** The census' gauge is one ratio, not a categorical series. */
export interface GaugeProps extends ChartProps {
  /** Non-negative measured amount; the filled arc is capped at max. */
  value: number;
  /** Upper limit in the same units as value; zero means no limit is set. */
  max: number;
  /** Suffix appended to the value and limit; defaults to an empty string. */
  unit?: string;
}
/** Displays one amount against a limit as a capped arc, retaining the actual numeric reading. */
export function Gauge({ width = 216, height = 140, value, max, unit = "", format: given, interactive = true, ...props }: GaugeProps) {
  const format = given ?? numberIn(props.lang), percent = percentIn(props.lang), m = wordsOf(props.words);
  const safe = countValue(value), limit = countValue(max);
  const fraction = limit ? Math.min(1, safe / limit) : 0;
  const summary = m.gaugeSummary(props.label, `${format(safe)}${unit}`, `${format(limit)}${unit}`, limit ? percent(Math.round(fraction * 100)) : undefined);
  const { path, cx, baseline } = gaugeLayout(width, height);
  return <Frame {...props} summary={summary} columns={[m.value, m.limit]} rows={[{ label: props.label, values: [format(safe), format(limit)] }]}>
    <div className="fx-chart-plot fx-chart-gauge" style={{ width, height }}><svg width={width} height={height} className="fx-chart-svg" role="img" aria-label={summary}><title>{summary}</title><path d={path} className="fx-chart-gauge-track" /><path d={path} pathLength={100} strokeDasharray={`${fraction * 100} 100`} className="fx-chart-gauge-fill" /><text x={cx} y={baseline - 2} textAnchor="middle" className="fx-chart-gauge-value">{format(safe)}{unit}</text><text x={cx} y={baseline + 22} textAnchor="middle" className="fx-chart-value">{limit ? m.ofLimit(`${format(limit)}${unit}`) : m.noLimit}</text></svg>{interactive && <ChartTip label={props.label} viewBox={[width, height]} points={[{ label: props.label, x: 50, y: 30, values: [{ label: m.value, value: `${format(safe)}${unit}` }, { label: m.limit, value: `${format(limit)}${unit}` }], hit: { x: 0, y: 0, width: 100, height: 100 } }]} />}</div>
  </Frame>;
}

export interface HeatGridProps extends ChartProps {
  /** Labelled rows of non-negative counts aligned to columns. */
  rows: readonly {
  /** Row name displayed beside the cells and in the data table. */
  label: string;
  /** Cell counts in column order; missing entries become zero. */
  values: readonly number[];
}[];
  /** Column labels in display order. */
  columns: readonly string[];
}
/** Displays a matrix of counts using a sequential intensity scale and accessible table. */
export function HeatGrid({ rows, columns, width = 600, height = 32 + rows.length * 40, format: given, interactive = true, ...props }: HeatGridProps) {
  const format = given ?? numberIn(props.lang), m = wordsOf(props.words);
  const max = Math.max(0, ...rows.flatMap(row => row.values.map(countValue)));
  const layout = heatLayout(rows.map(row => row.label), columns.length, width, height);
  const { width: w, height: h, left, top, cellWidth, cellHeight } = layout;
  const summary = m.heatSummary(props.label, rows.length, columns.length, format(max));
  const tips: ChartTipPoint[] = [];
  return <Frame {...props} summary={summary} columns={columns} rows={columns.length ? rows.map(row => ({ label: row.label, values: columns.map((_, i) => format(countValue(row.values[i] ?? 0))) })) : []}>
    <div className="fx-chart-scroll" tabIndex={0} role="region" aria-label={m.heatRegion}><HeatSurface className="fx-chart-plot" style={{ width: w, height: h }}><svg width={w} height={h} className="fx-chart-svg" role="img" aria-label={summary}><title>{summary}</title>{columns.map((column, j) => <text key={j} x={left + (j + 0.5) * cellWidth} y={18} textAnchor="middle" className="fx-chart-axis"><title>{column}</title>{fitLabel(column, cellWidth - 8)}</text>)}{rows.map((row, i) => <g key={i}><text x={left - 12} y={top + (i + 0.5) * cellHeight + 4} textAnchor="end" className="fx-chart-axis"><title>{row.label}</title>{fitLabel(row.label, left - 12)}</text>{columns.map((column, j) => {
      const value = countValue(row.values[j] ?? 0), x = left + j * cellWidth, y = top + i * cellHeight;
      const step = Math.max(1, Math.ceil(value / (max || 1) * 5)) as ChartSlot;
      const tone: ChartTone = `sequential-${step}`;
      tips.push({ label: m.heatCell(row.label, column), x: (x + cellWidth / 2) / w * 100, y: (y + cellHeight / 2) / h * 100, values: [{ label: m.value, value: format(value) }], hit: { x: x / w * 100, y: y / h * 100, width: (cellWidth - 2) / w * 100, height: (cellHeight - 2) / h * 100 } });
      return <g key={j} data-heat-cell=""><rect x={x} y={y} width={cellWidth - 2} height={cellHeight - 2} rx={4} className="fx-chart-mark" style={style({ tone })} /><text x={x + (cellWidth - 2) / 2} y={y + (cellHeight - 2) / 2 + 4} textAnchor="middle" className="fx-chart-heat-value" data-text={step <= 3 ? "ink" : "white"}><title>{format(value)}</title>{fitLabel(format(value), cellWidth - 10, 13)}</text></g>;
    })}</g>)}</svg>{interactive && <ChartTip label={props.label} points={tips} viewBox={[w, h]} />}</HeatSurface></div>
    <Legend lang={props.lang} words={props.words} items={[{ label: m.heatLowest(format(0), format(max / 5)), tone: "sequential-1" }, { label: m.heatHighest(format(max * 4 / 5), format(max)), tone: "sequential-5" }]} />
  </Frame>;
}

/** Only the first load uses a skeleton. Pass loading to retain existing data on refetch. */
export function ChartSkeleton({ label: given, words, className, ...props }: Omit<ComponentProps<"div">, "children"> & {
  /** Loading announcement; defaults to "Loading chart". */
  label?: string;
  /** The chart family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<ChartsMessages>;
}) {
  const label = given ?? wordsOf(words).loadingChart;
  return <div {...props} className={cx("fx-chart-skeleton", className)} role="status" aria-label={label}><span>{label}</span><div aria-hidden="true" /></div>;
}
