"use client";

import { NoMatch, type ViewFilter } from "@/components/views/ViewStates";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CHIP_COLOURS } from "@/lib/core/fields/colours";
import type { Operand } from "@/lib/core/query/ast";
import type { ObjectTypeDef } from "@/lib/core/types";
import type { Person, TeamRef } from "@/lib/ui/directory";
import type { ChartData } from "@/lib/ui/view-data";
import { groupLabel } from "../table/TableView";
import { currencyDigits, formatMoney } from "@/components/fields/format";
import { EmptyState } from "@/packages/brand/react/feedback";
import { ChartColumn } from "lucide-react";

/**
 * Every number counts only records the viewer can read (groupCounts / groupAggregates on the server). Colour
 * follows the entity, never its rank. Every mark is focusable and names its group and value; "Show as table"
 * gives the same numbers.
 */
type Props = { data: ChartData; groupBy: Operand; defs: ObjectTypeDef; people: readonly Person[]; teams: readonly TeamRef[]; filter?: ViewFilter };

/** `own`: the colour is the group's own (a stage or choice), not a palette fill-in. */
export interface ChartPoint { label: string; value: number; count: number; colour: string; own: boolean }

const WIDE = 800, H = 320, PAD = { top: 32, right: 16, bottom: 44, left: 64 };
const nf = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 });

export function chartPoints(data: ChartData, groupBy: Operand, defs: ObjectTypeDef, people: readonly Person[], teams: readonly TeamRef[]): ChartPoint[] {
  let next = 0;
  return data.groups.map((g) => {
    const { label, colour } = groupLabel(g.key, groupBy, defs, people, teams);
    return { label, value: g.value, count: g.count, colour: colour ?? CHIP_COLOURS[next++ % CHIP_COLOURS.length]!, own: !!colour };
  });
}

/** A currency field sums minor units. */
interface Fmt { value: (v: number) => string; axis: (v: number) => string; short: (v: number) => string }
function formatsOf(data: ChartData): Fmt {
  const f = data.measure.agg !== "count" ? data.measureField : null;
  const code = f?.type === "currency" ? f.options.currency ?? "GBP" : null;
  const plain = { value: (v: number) => nf.format(v), axis: (v: number) => nf.format(v), short: (v: number) => nf.format(v) };
  if (!code) return plain;
  try {
    const whole = new Intl.NumberFormat("en-GB", { style: "currency", currency: code, maximumFractionDigits: 0 });
    const round = new Intl.NumberFormat("en-GB", { style: "currency", currency: code, notation: "compact", maximumSignificantDigits: 3 });
    const digits = currencyDigits(code);
    // From a million up, "$750m": in full, the figures ran over the axis's name and past the card's edge.
    const axis = (v: number) => (Math.abs(v / 10 ** digits) >= 1e6 ? round : whole).format(v / 10 ** digits);
    return { value: (v) => formatMoney(v, code), axis, short: (v) => round.format(v / 10 ** digits) };
  } catch {
    return plain;
  }
}

export function measureLabel(data: ChartData): string {
  if (data.measure.agg === "count") return "Records";
  const name = data.measureField?.name ?? data.measure.field;
  return { sum: `Total ${name}`, avg: `Average ${name}`, min: `Lowest ${name}`, max: `Highest ${name}` }[data.measure.agg];
}

function ticks(max: number): number[] {
  if (max <= 0) return [0];
  const step0 = max / 4;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0)!;
  const out: number[] = [];
  for (let v = 0; v <= max + step * 0.001; v += step) out.push(Number(v.toFixed(10)));
  if (out[out.length - 1]! < max) out.push(out[out.length - 1]! + step);
  return out;
}

const noUpdates = () => () => {};
export function ChartView({ data, groupBy, defs, people, teams, filter }: Props) {
  const [asTable, setAsTable] = useState(false);
  // A press before React holds the page would do nothing, so the toggle is offered once the view has hydrated.
  const hydrated = useSyncExternalStore(noUpdates, () => true, () => false);
  const points = chartPoints(data, groupBy, defs, people, teams);
  const measure = measureLabel(data);
  const title = `${measure} by ${groupName(groupBy, defs)}`;
  const fmt = formatsOf(data);
  const markLabel = (p: ChartPoint) => `${p.label}: ${fmt.value(p.value)}${data.measure.agg !== "count" ? ` (${p.count} record${p.count === 1 ? "" : "s"})` : ""}`;

  return (
    <section className="wl-chart" aria-label={title}>
      <div className="wl-row">
        <h2 className="wl-chart-title">{title}</h2>
        <span className="wl-spacer" />
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" aria-pressed={asTable} disabled={!hydrated} onClick={() => setAsTable((t) => !t)}>
          {asTable ? "Show as chart" : "Show as table"}
        </button>
      </div>
      {points.length === 0 ? (filter ? <NoMatch bare filter={filter} /> : <EmptyState bare icon={ChartColumn} title="Nothing to chart yet" hint="The chart fills in as records are added." />)
        : asTable ? <ChartTable points={points} measure={measure} groupName={groupName(groupBy, defs)} fmt={fmt} totalled={data.measure.agg === "count" || data.measure.agg === "sum"} />
        : data.type === "pie" ? <Pie points={points} title={title} markLabel={markLabel} fmt={fmt} />
        : <Cartesian points={points} type={data.type} title={title} markLabel={markLabel} measure={measure} fmt={fmt} />}
    </section>
  );
}

function groupName(groupBy: Operand, defs: ObjectTypeDef): string {
  if ("attr" in groupBy) return ({ created_by: "creator", updated_by: "last editor", board: "board" } as Record<string, string>)[groupBy.attr] ?? groupBy.attr;
  return defs.fields.find((f) => f.key === groupBy.field)?.name.toLowerCase() ?? groupBy.field;
}

/** A count or a sum adds up, so the table ends on its total; an average, a lowest or a highest does not. */
function ChartTable({ points, measure, groupName, fmt, totalled }: { points: ChartPoint[]; measure: string; groupName: string; fmt: Fmt; totalled: boolean }) {
  return (
    <table className="wl-chart-table">
      <thead><tr><th scope="col">{groupName[0]!.toUpperCase() + groupName.slice(1)}</th><th scope="col">{measure}</th></tr></thead>
      <tbody>{points.map((p, i) => <tr key={i}><th scope="row">{p.label}</th><td className="fx-num">{fmt.value(p.value)}</td></tr>)}</tbody>
      {totalled && points.length > 1 && <tfoot><tr><th scope="row">Total</th><td className="fx-num">{fmt.value(points.reduce((a, p) => a + p.value, 0))}</td></tr></tfoot>}
    </table>
  );
}

type MarkProps = { points: ChartPoint[]; title: string; markLabel: (p: ChartPoint) => string; fmt: Fmt };

function Cartesian({ points, type, title, markLabel, measure, fmt }: MarkProps & { type: "bar" | "line"; measure: string }) {
  const [hover, setHover] = useState<number | null>(null);
  // As wide as its place, never under 320: drawn at 800 and shrunk to a phone, the words were 5px.
  const [W, setW] = useState(WIDE);
  const svg = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const el = svg.current?.parentElement;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => { const w = Math.round(e!.contentRect.width); if (w > 0) setW(Math.max(320, Math.min(WIDE, w))); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const t = ticks(Math.max(0, ...points.map((p) => p.value)));
  const top = t[t.length - 1]! || 1;
  // The figures' own room (about 6.5px a character), beside the axis's name.
  const left = Math.max(PAD.left, 30 + Math.ceil(6.5 * Math.max(...t.map((v) => fmt.axis(v).length))));
  const iw = W - left - PAD.right, ih = H - PAD.top - PAD.bottom;
  const band = iw / points.length;
  const y = (v: number) => PAD.top + ih - (Math.max(0, v) / top) * ih;
  const x = (i: number) => left + band * i + band / 2;
  const barW = Math.min(72, Math.max(4, band - 2 * Math.max(2, band * 0.18)));
  const every = Math.ceil(points.length / Math.max(1, Math.min(12, Math.floor(iw / 56)))); // label at most ~12 categories, one per 56px
  // A bar's figure is written in full where every one fits over its bar, else rounded, else not at all; in full on hover or focus.
  const figure = [fmt.value, fmt.axis, fmt.short].find((f) => points.every((p) => f(p.value).length * 7.5 <= band));
  const labelled = points.length <= 12 && !!figure;
  // A name gets the letters its band has room for (about 7px each).
  const fit = Math.max(4, Math.min(14, Math.floor((band * every) / 7)));
  return (
    <svg ref={svg} className="wl-chart-svg" viewBox={`0 0 ${W} ${H}`} role="group" aria-label={title}>
      <text x={12} y={PAD.top + ih / 2} className="wl-chart-axis" transform={`rotate(-90 12 ${PAD.top + ih / 2})`} textAnchor="middle">{measure}</text>
      {t.map((v) => (
        <g key={v} aria-hidden>
          <line x1={left} x2={W - PAD.right} y1={y(v)} y2={y(v)} className="wl-chart-grid" />
          <text x={left - 8} y={y(v)} dy="0.32em" textAnchor="end" className="wl-chart-axis">{fmt.axis(v)}</text>
        </g>
      ))}
      {points.map((p, i) => (i % every === 0 ? (
        <text key={i} x={x(i)} y={H - PAD.bottom + 18} textAnchor="middle" className="wl-chart-cat" aria-hidden>{p.label.length > fit ? `${p.label.slice(0, fit - 1)}…` : p.label}</text>
      ) : null))}
      <line x1={left} x2={W - PAD.right} y1={PAD.top + ih} y2={PAD.top + ih} className="wl-chart-base" aria-hidden />
      {type === "line" && points.length > 1 && (
        <polygon aria-hidden className="wl-chart-area" points={`${x(0)},${PAD.top + ih} ${points.map((p, i) => `${x(i)},${y(p.value)}`).join(" ")} ${x(points.length - 1)},${PAD.top + ih}`} />
      )}
      {type === "line" && points.length > 1 && (
        <polyline aria-hidden fill="none" className="wl-chart-line" points={points.map((p, i) => `${x(i)},${y(p.value)}`).join(" ")} />
      )}
      {points.map((p, i) => {
        const label = markLabel(p);
        const on = hover === i;
        return (
          <g key={i} tabIndex={0} role="img" aria-label={label} className="wl-chart-mark" data-colour={type === "bar" && p.own ? p.colour : undefined}
            onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}>
            <title>{label}</title>
            {/* hit target wider than the mark */}
            <rect x={left + band * i} y={PAD.top} width={band} height={ih} fill="transparent" />
            {type === "bar"
              ? <path className="wl-chart-bar" d={barPath(x(i) - barW / 2, y(p.value), barW, PAD.top + ih - y(p.value))} />
              : <circle className="wl-chart-dot" cx={x(i)} cy={y(p.value)} r={on ? 6 : 4} />}
            {(on || (type === "bar" && labelled)) && <text x={x(i)} y={Math.max(14, y(p.value) - 8)} textAnchor="middle" className="wl-chart-value">{(on || !figure ? fmt.value : figure)(p.value)}</text>}
          </g>
        );
      })}
    </svg>
  );
}

function barPath(x: number, y: number, w: number, h: number): string {
  if (h <= 0) return "";
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function Pie({ points, title, markLabel, fmt }: MarkProps) {
  const total = points.reduce((n, p) => n + Math.max(0, p.value), 0);
  const R = 110, cx = 130, cy = 130;
  let angle = -Math.PI / 2;
  const slices = points.map((p) => {
    const a = total ? (Math.max(0, p.value) / total) * Math.PI * 2 : 0;
    const s = { p, from: angle, to: angle + a };
    angle += a;
    return s;
  });
  const pt = (a: number) => `${cx + R * Math.cos(a)},${cy + R * Math.sin(a)}`;
  const pct = (v: number) => (total ? `${Math.round((Math.max(0, v) / total) * 100)}%` : "0%");
  return (
    <div className="wl-row wl-pie">
      <svg className="wl-chart-svg wl-chart-pie" viewBox="0 0 260 260" role="group" aria-label={title}>
        {slices.map(({ p, from, to }, i) => {
          const label = `${markLabel(p)}, ${pct(p.value)}`;
          const d = to - from >= Math.PI * 2 - 1e-9
            ? `M${cx - R},${cy}A${R},${R} 0 1 1 ${cx + R},${cy}A${R},${R} 0 1 1 ${cx - R},${cy}Z`
            : `M${cx},${cy}L${pt(from)}A${R},${R} 0 ${to - from > Math.PI ? 1 : 0} 1 ${pt(to)}Z`;
          return (
            <path key={i} d={d} tabIndex={0} role="img" aria-label={label} className="wl-chart-slice" data-colour={p.colour}>
              <title>{label}</title>
            </path>
          );
        })}
        <circle cx={cx} cy={cy} r={R * 0.58} className="wl-chart-hole" aria-hidden />
        <text x={cx} y={cy} textAnchor="middle" className="wl-chart-total" aria-hidden>{fmt.value(total)}</text>
        <text x={cx} y={cy + 22} textAnchor="middle" className="wl-chart-total-label" aria-hidden>in all</text>
      </svg>
      <ul className="wl-chart-legend" aria-label="Legend">
        {points.map((p, i) => (
          <li key={i}><span className="wl-dot" data-colour={p.colour} aria-hidden /> {p.label} <span className="wl-muted fx-num">{fmt.value(p.value)} · {pct(p.value)}</span></li>
        ))}
      </ul>
    </div>
  );
}
