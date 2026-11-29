import type { ReactNode } from "react";
import Link from "next/link";
import { CalendarRange, CircleDot, MoveRight, TrendingDown, TrendingUp } from "lucide-react";
import { niceTicks } from "@codefox/shared/charts/geometry";
import { cx } from "@/components/ui";
import { rem } from "@/lib/utils";
import type { PipelineFlow } from "@/modules/reporting/period-views";

/**
 * Reports' pictures. Server-rendered, no chart library: HTML and one SVG per
 * flow, drawn with the `--viz-*` roles (globals.css): `focus` for what the
 * picture is about, in the hue of the family its card names (`data-viz`:
 * outreach on Calls, leads on Leads, the pipeline's indigo where none is
 * named), `rest` for everything else, `good` and `bad` only where a mark
 * means a win or a loss, and `pipeline` for a series that is the pipeline's
 * beside another family's. A whole split into separate kinds of thing takes
 * the categorical set (`--viz-cat-1…8`). Every mark carries a `data-tip` for the hover
 * layer (chart-tip.tsx) and, where there are records behind it, is the link
 * to them.
 *
 * Why this stays local (re-checked after Fennec's tile and card
 * charts moved to brand's `FluidCharts`, which now has status tones, linked
 * rows and a fluid server-rendered mode). What is left here is not a chart
 * type two products would draw: the pipeline flow diagram, the ledger, the
 * scatter, the period-over-period change rows, the weekday and hour matrix
 * and the day columns with a target rule are Fennec's own reports, and every
 * mark in them is a link to its records with a `data-tip` for Fennec's hover
 * layer (chart-tip.tsx). `SplitBar` is the nearest to `FluidStackBar`, but its
 * parts are also filter chips (a selected state, a link each, a faded
 * unselected segment), which a legend row is not. Brand's own rule is that a
 * screen belongs in packages/brand once two products have drawn it; none of
 * these has a second product yet.
 */

export type VizTone = "focus" | "pipeline" | "rest" | "faint" | "good" | "bad";
export const TONE: Record<VizTone, string> = {
  focus: "var(--viz-focus)",
  /** The pipeline's own hue whatever the card's family: calls that went to the pipeline. */
  pipeline: "var(--viz-pipeline)",
  rest: "var(--viz-rest)",
  /** Lighter than rest: what is counted but belongs to neither side. */
  faint: "color-mix(in srgb, var(--viz-rest) 45%, var(--card))",
  good: "var(--viz-good)",
  bad: "var(--viz-bad)",
};

/** A sequential step of the focus hue over the card: 0 is a faint wash, 1 the full colour. */
export const shade = (share: number) => `color-mix(in srgb, var(--viz-focus) ${Math.round(12 + 88 * Math.max(0, Math.min(1, share)))}%, var(--card))`;

export const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : null);

/** Which clock a picture reads: the dates picked, or now whatever the dates. */
export function Clock({ now, children }: { now?: boolean; children: ReactNode }) {
  const Icon = now ? CircleDot : CalendarRange;
  return (
    <span className={cx(
      "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium",
      now ? "border-border text-muted-foreground" : "border-[var(--fx-accent)]/40 bg-[var(--fx-accent-soft)] text-accent-700",
    )}>
      <Icon size={12} aria-hidden />
      {children}
    </span>
  );
}

/** A small legend: a swatch and a word per tone. */
export function Legend({ items }: { items: Array<{ tone: VizTone | "ring" | "line"; label: ReactNode }> }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map((item, i) => (
        <li key={i} className="flex items-center gap-1.5">
          {item.tone === "ring" ? (
            <span aria-hidden className="size-2.5 rounded-full border-2 border-[var(--viz-rest)] bg-card" />
          ) : item.tone === "line" ? (
            <span aria-hidden className="h-0.5 w-3.5 rounded-full bg-foreground/60" />
          ) : (
            <span aria-hidden className="size-2.5 rounded-[3px]" style={{ background: TONE[item.tone] }} />
          )}
          {item.label}
        </li>
      ))}
    </ul>
  );
}

/** A number that opens its records, or just the number. */
export function Num({ href, children, className }: { href?: string; children: ReactNode; className?: string }) {
  const cls = cx("font-semibold text-foreground tabular-nums", className);
  return href ? <Link href={href} className={cx(cls, "underline decoration-[var(--fx-accent)]/50 underline-offset-4 hover:text-accent-700")}>{children}</Link> : <strong className={cls}>{children}</strong>;
}

interface ChangeRow {
  key: string;
  label: string;
  current: number;
  previous: number;
  href?: string;
  /** More is bad news (opportunities lost). */
  downIsGood?: boolean;
  tip: string;
}

/**
 * Each measure as a dumbbell on its own scale: the hollow dot is the stretch
 * before, the filled one these dates, so the direction and the size of the
 * change read before any number does. Each row is its own little chart with
 * both ends printed, which is why their scales may differ.
 */
export function ChangeRows({ rows }: { rows: ChangeRow[] }) {
  return (
    <ul className="divide-y divide-border">
      {rows.map((row) => {
        const top = Math.max(row.current, row.previous, 1) * 1.1;
        const a = (row.previous / top) * 100;
        const b = (row.current / top) * 100;
        const diff = row.current - row.previous;
        const good = diff === 0 ? null : (diff > 0) !== !!row.downIsGood;
        const body = (
          <>
            <span className="min-w-0 truncate text-sm">{row.label}</span>
            <span aria-hidden className="relative block h-5">
              <span className="absolute inset-x-0 top-1/2 h-px bg-border" />
              <span className="absolute top-1/2 h-[3px] -translate-y-1/2 rounded-full"
                style={{ left: `${Math.min(a, b)}%`, width: `${Math.abs(b - a)}%`, background: diff > 0 ? TONE.focus : TONE.rest }} />
              <span className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--viz-rest)] bg-card" style={{ left: `${a}%` }} />
              <span className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-card" style={{ left: `${b}%`, background: TONE.focus }} />
            </span>
            <span className="flex items-baseline justify-end gap-2 whitespace-nowrap">
              <strong className="text-base font-semibold tabular-nums">{row.current.toLocaleString("en-GB")}</strong>
              {good === null ? (
                <span className="w-12 text-right text-xs text-muted-foreground">same</span>
              ) : (
                <span className={cx("inline-flex w-12 items-center justify-end gap-0.5 text-xs font-semibold tabular-nums", good ? "text-[var(--fx-success)]" : "text-danger-700")}>
                  {diff > 0 ? <TrendingUp size={12} aria-hidden /> : <TrendingDown size={12} aria-hidden />}
                  {diff > 0 ? "+" : "−"}{Math.abs(diff)}
                </span>
              )}
            </span>
          </>
        );
        const cls = "grid grid-cols-[minmax(7rem,10rem)_minmax(4rem,1fr)_6.5rem] items-center gap-4 px-5 py-2.5";
        return (
          <li key={row.key}>
            {row.href ? (
              <Link href={row.href} data-tip={row.tip} className={cx(cls, "hover:bg-[var(--fx-hover,var(--fx-accent-soft))] focus-visible:bg-[var(--fx-accent-soft)]")}>{body}</Link>
            ) : (
              <div data-tip={row.tip} tabIndex={0} className={cls}>{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

interface PassRow {
  key: string;
  label: string;
  reached: number;
  further: number;
  stayed: number;
  back?: number;
  out: number;
  href?: string;
  /** What the line under the bar says, beside the reached count. */
  note?: ReactNode;
  tip: string;
}

/**
 * How far the records that reached each stage got: one bar per stage as long
 * as the number that reached it, split into those that went further (the
 * colour), those still there (grey) and those that dropped out (red). Drop-off
 * is the red's share, printed beside it.
 */
export function PassBars({ rows, words }: { rows: PassRow[]; words: { reached: (n: number) => string; out: (n: number, pct: number) => string } }) {
  const scale = Math.max(1, ...rows.map((r) => r.reached));
  return (
    <ol className="space-y-1">
      {rows.map((row) => {
        const parts: Array<[VizTone, number, string]> = [
          ["focus", row.further, "further"],
          ["rest", row.stayed + (row.back ?? 0), "stayed"],
          ["bad", row.out, "out"],
        ];
        const outPct = percent(row.out, row.reached);
        const body = (
          <>
            <span className="min-w-0 truncate text-sm font-medium">{row.label}</span>
            <span className="order-last col-span-2 flex h-3 min-w-0 gap-0.5 sm:order-none sm:col-span-1" style={{ width: `${Math.max(row.reached ? 3 : 0, (row.reached / scale) * 100)}%` }} aria-hidden>
              {row.reached === 0 ? null : parts.filter(([, n]) => n > 0).map(([tone, n, key], i, shown) => (
                <span key={key} className={cx("block h-full min-w-1", i === 0 && "rounded-l-[4px]", i === shown.length - 1 && "rounded-r-[4px]")}
                  style={{ flexGrow: n, background: TONE[tone] }} />
              ))}
            </span>
            <span className="flex items-baseline justify-end gap-3 whitespace-nowrap text-xs text-muted-foreground">
              <span><strong className="text-sm font-semibold text-foreground tabular-nums">{row.reached}</strong> {words.reached(row.reached)}</span>
              {row.note ?? (row.out > 0 && outPct !== null ? <span className="font-medium text-danger-700">{words.out(row.out, outPct)}</span> : null)}
            </span>
          </>
        );
        // On a phone the bar takes its own line under the label and the counts.
        const cls = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 rounded-lg px-2 py-2 sm:grid-cols-[minmax(6.5rem,11rem)_minmax(3rem,1fr)_minmax(8rem,auto)]";
        return (
          <li key={row.key}>
            {row.href ? (
              <Link href={row.href} data-tip={row.tip} className={cx(cls, "hover:bg-[var(--fx-hover,var(--fx-accent-soft))]")}>{body}</Link>
            ) : (
              <div data-tip={row.tip} tabIndex={0} className={cls}>{body}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

const FLOW_TONE: Record<PipelineFlow["links"][number]["kind"], VizTone> = {
  stayed: "rest",
  back: "rest",
  forward: "focus",
  added: "focus",
  won: "good",
  lost: "bad",
};
const NODE_TONE: Record<string, string> = { opened: TONE.focus, reopened: TONE.focus, won: TONE.good, lost: TONE.bad };

interface Placed { key: string; top: number; height: number; label: string; count: number; tone: string }

/** Lay one column of nodes out top to bottom, `unit` pixels per opportunity, centred. */
function column(nodes: PipelineFlow["start"], unit: number, gap: number, height: number, name: (n: PipelineFlow["start"][number]) => string): Placed[] {
  const used = nodes.reduce((h, n) => h + n.count * unit, 0) + gap * Math.max(0, nodes.length - 1);
  let y = (height - used) / 2;
  return nodes.map((n) => {
    const placed = { key: n.key, top: y, height: n.count * unit, label: name(n), count: n.count, tone: NODE_TONE[n.kind] ?? "color-mix(in srgb, var(--foreground) 45%, var(--card))" };
    y += n.count * unit + gap;
    return placed;
  });
}

/** Labels at their node's middle, pushed apart so two never overlap. */
function labelTops(placed: Placed[], height: number, line = 34): number[] {
  const tops = placed.map((p) => p.top + p.height / 2 - line / 2);
  for (let i = 1; i < tops.length; i++) tops[i] = Math.max(tops[i]!, tops[i - 1]! + line);
  const over = (tops.at(-1) ?? 0) + line - height;
  if (over > 0) for (let i = tops.length - 1; i >= 0; i--) tops[i] = Math.min(tops[i]! - over, i < tops.length - 1 ? tops[i + 1]! - line : Infinity);
  return tops;
}

/**
 * Where every opportunity stood when the dates began (left) and where it
 * stood when they ended (right), one band per path, as wide as the
 * opportunities on it: grey where it stayed or went back, the accent where it
 * moved on or opened, green to Won and red to Fell off. Each band opens its
 * records.
 */
export function FlowDiagram({
  flow,
  name,
  hrefFor,
  tipFor,
  heads,
}: {
  flow: PipelineFlow;
  name: (node: PipelineFlow["start"][number]) => string;
  hrefFor: (link: PipelineFlow["links"][number]) => string | undefined;
  tipFor: (link: PipelineFlow["links"][number], from: string, to: string) => string;
  heads: [string, string];
}) {
  const total = flow.links.reduce((n, l) => n + l.deals.length, 0);
  const gap = 10;
  const height = Math.max(150, Math.min(420, total * 30 + gap * Math.max(flow.start.length, flow.end.length)));
  const unit = (height - gap * (Math.max(flow.start.length, flow.end.length) - 1)) / Math.max(1, total);
  const left = column(flow.start, unit, gap, height, name);
  const right = column(flow.end, unit, gap, height, name);
  const leftAt = new Map(left.map((p) => [p.key, p]));
  const rightAt = new Map(right.map((p) => [p.key, p]));
  const order = (key: string, side: Placed[]) => side.findIndex((p) => p.key === key);
  // Bands leave each node in the order of where they land, and land in the order they left, so few cross.
  const outY = new Map(left.map((p) => [p.key, p.top]));
  const inY = new Map(right.map((p) => [p.key, p.top]));
  const sorted = [...flow.links].sort((a, b) => order(a.from, left) - order(b.from, left) || order(a.to, right) - order(b.to, right));
  const bands = sorted.map((link) => {
    const h = link.deals.length * unit;
    const y0 = outY.get(link.from)!;
    outY.set(link.from, y0 + h);
    return { link, y0, h, y1: 0 };
  });
  for (const band of [...bands].sort((a, b) => order(a.link.to, right) - order(b.link.to, right) || order(a.link.from, left) - order(b.link.from, left))) {
    band.y1 = inY.get(band.link.to)!;
    inY.set(band.link.to, band.y1 + band.h);
  }
  const inset = unit > 6 ? 1 : 0; // the surface gap between touching bands
  const labels = (placed: Placed[], align: "left" | "right") => {
    const tops = labelTops(placed, height);
    return placed.map((p, i) => (
      <div key={p.key} className={cx("absolute inset-x-0 flex min-h-8 flex-col justify-center leading-tight", align === "left" ? "items-end pr-3 text-right" : "items-start pl-3")} style={{ top: tops[i] }}>
        <span className="max-w-full truncate text-xs text-muted-foreground">{p.label}</span>
        <strong className="text-sm font-semibold tabular-nums">{p.count}</strong>
      </div>
    ));
  };
  return (
    <div className="grid grid-cols-[minmax(5.5rem,11rem)_minmax(6rem,1fr)_minmax(5.5rem,11rem)]">
      <p className="pr-3 pb-2 text-right text-xs font-semibold tracking-wide text-muted-foreground uppercase">{heads[0]}</p>
      <span />
      <p className="pb-2 pl-3 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{heads[1]}</p>
      <div className="relative" style={{ height }}>{labels(left, "left")}</div>
      <div className="relative" style={{ height }}>
        <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" role="img" aria-label={`${heads[0]} to ${heads[1]}`}>
          {bands.map(({ link, y0, h, y1 }) => {
            const a = y0 + inset, b = y1 + inset, hh = Math.max(1, h - inset * 2);
            const d = `M0,${a} C50,${a} 50,${b} 100,${b} L100,${b + hh} C50,${b + hh} 50,${a + hh} 0,${a + hh} Z`;
            const from = leftAt.get(link.from)?.label ?? link.from;
            const to = rightAt.get(link.to)?.label ?? link.to;
            const path = <path d={d} fill={TONE[FLOW_TONE[link.kind]]} className="opacity-60 transition-opacity hover:opacity-90" data-tip={tipFor(link, from, to)} />;
            const href = hrefFor(link);
            return href ? <a key={`${link.from}>${link.to}`} href={href} aria-label={tipFor(link, from, to).split("\n").join(", ")}>{path}</a> : <g key={`${link.from}>${link.to}`}>{path}</g>;
          })}
        </svg>
        {left.map((p) => <span key={p.key} aria-hidden className="absolute left-0 w-1.5 -translate-x-full rounded-l-[3px]" style={{ top: p.top, height: Math.max(2, p.height), background: p.tone }} />)}
        {right.map((p) => <span key={p.key} aria-hidden className="absolute right-0 w-1.5 translate-x-full rounded-r-[3px]" style={{ top: p.top, height: Math.max(2, p.height), background: p.tone }} />)}
      </div>
      <div className="relative" style={{ height }}>{labels(right, "right")}</div>
    </div>
  );
}

/** "5 + 1 − 0 − 0 = 6": a period's arithmetic written out, each term opening its records. */
export function Ledger({ terms }: { terms: Array<{ op?: "+" | "−" | "="; label: string; value: number; href?: string; tone?: VizTone }> }) {
  return (
    <p className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1.5 text-sm">
      {terms.map((term, i) => (
        <span key={i} className="inline-flex items-baseline gap-1.5">
          {term.op ? <span aria-hidden className="text-muted-foreground">{term.op}</span> : null}
          <Num href={term.href} className={cx("text-base", term.tone === "good" && "text-[var(--fx-success)]", term.tone === "bad" && term.value > 0 && "text-danger-700")}>{term.value}</Num>
          <span className="text-xs text-muted-foreground">{term.label}</span>
        </span>
      ))}
    </p>
  );
}

export interface DayColumn {
  key: string;
  /** Under the column: the day of the month, or the week's first day. */
  label: string;
  /** A day off the working week reads quieter. */
  weekend?: boolean;
  netNew: number;
  toPipeline: number;
  /** Counted in neither: drawn lightest, on top. */
  unattributed?: number;
  href?: string;
  tip: string;
}

/**
 * Calls per day: outreach in the card's hue (outreach's orange on Calls and
 * the Overview), calls to the pipeline in the pipeline's indigo on top,
 * unattributed ones in the lightest grey above them, and the daily calling
 * target as a line across when one is set. One axis, in calls.
 */
export function DayColumns({ days, target, targetLabel, height = 168 }: { days: DayColumn[]; target?: number; targetLabel?: string; height?: number }) {
  const max = Math.max(1, target ?? 0, ...days.map((d) => d.netNew + d.toPipeline + (d.unattributed ?? 0)));
  const ticks = niceTicks(max, 4, true);
  const ceiling = ticks.at(-1) ?? max;
  const y = (v: number) => `${(v / ceiling) * 100}%`;
  return (
    <div className="flex gap-3">
      <ul className="flex shrink-0 flex-col-reverse justify-between text-xs text-foreground/70 tabular-nums" style={{ height: rem(height) }} aria-hidden>
        {ticks.map((t) => <li key={t} className="leading-none">{t}</li>)}
      </ul>
      <div className="min-w-0 flex-1 overflow-x-auto overscroll-x-contain">
        <div style={{ minWidth: days.length * 14 }}>
          <div className="relative flex items-end gap-0.5 border-b border-border" style={{ height: rem(height) }}>
            <div aria-hidden className="pointer-events-none absolute inset-0 flex flex-col-reverse justify-between">
              {ticks.map((t) => <span key={t} className="block border-t border-border/50" />)}
            </div>
            {target ? (
              <div aria-hidden className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-foreground/60" style={{ bottom: y(target) }}>
                <span className="absolute right-0 -translate-y-full rounded bg-card px-1 text-xs font-semibold text-foreground">{targetLabel}</span>
              </div>
            ) : null}
            {days.map((d) => {
              const col = (
                <span className="flex h-full w-full max-w-6 flex-col justify-end gap-0.5">
                  {d.unattributed ? <span className="block w-full rounded-t-[4px]" style={{ height: y(d.unattributed), background: TONE.faint }} /> : null}
                  {d.toPipeline > 0 ? <span className={cx("block w-full", d.unattributed ? "" : "rounded-t-[4px]")} style={{ height: y(d.toPipeline), background: TONE.pipeline }} /> : null}
                  {d.netNew > 0 ? <span className={cx("block w-full", d.toPipeline > 0 || d.unattributed ? "" : "rounded-t-[4px]")} style={{ height: y(d.netNew), background: TONE.focus }} /> : null}
                </span>
              );
              const cls = "relative flex h-full min-w-0 flex-1 items-end justify-center rounded-t-sm hover:bg-[var(--fx-hover,var(--fx-accent-soft))]";
              return d.href ? (
                <Link key={d.key} href={d.href} data-tip={d.tip} className={cls}>{col}</Link>
              ) : (
                <span key={d.key} data-tip={d.tip} tabIndex={0} className={cls}>{col}</span>
              );
            })}
          </div>
          <div className="flex gap-0.5 pt-1" aria-hidden>
            {days.map((d) => (
              <span key={d.key} className={cx("min-w-0 flex-1 text-center text-xs tabular-nums", d.weekend ? "text-muted-foreground/60" : "text-foreground/70")}>{d.label}</span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

interface HeatCell { weekday: number; hour: number; dials: number; answered: number }

/**
 * Net-new dials by weekday and hour on the business clock, darker where more
 * were made, with the share answered per hour as a strip of bars under the
 * same columns. Hours with fewer than three dials leave the strip empty
 * rather than claim a rate off one call.
 */
export function Heatmap({ cells, days, hours, tip, rateTip, words }: {
  cells: HeatCell[];
  days: Array<{ weekday: number; label: string }>;
  hours: number[];
  tip: (cell: HeatCell, day: string) => string;
  rateTip: (hour: number, dials: number, answered: number) => string;
  words: { answered: string };
}) {
  const at = new Map(cells.map((c) => [`${c.weekday}:${c.hour}`, c]));
  const max = Math.max(1, ...cells.map((c) => c.dials));
  const byHour = hours.map((hour) => cells.filter((c) => c.hour === hour).reduce((s, c) => ({ dials: s.dials + c.dials, answered: s.answered + c.answered }), { dials: 0, answered: 0 }));
  const grid = { gridTemplateColumns: `2.25rem repeat(${hours.length}, minmax(1.25rem, 1fr))` };
  return (
    <div className="overflow-x-auto overscroll-x-contain">
      <div className="grid min-w-max gap-0.5 sm:min-w-0" style={grid}>
        <span />
        {hours.map((h) => <span key={h} className="pb-1 text-center text-xs text-foreground/70 tabular-nums">{h % 2 === 0 || hours.length <= 12 ? String(h).padStart(2, "0") : ""}</span>)}
        {days.map((day) => (
          <div key={day.weekday} className="contents">
            <span className="flex items-center text-xs text-foreground/70">{day.label}</span>
            {hours.map((hour) => {
              const cell = at.get(`${day.weekday}:${hour}`);
              return cell ? (
                <span key={hour} tabIndex={0} data-tip={tip(cell, day.label)} className="h-7 rounded-[4px] outline-offset-1 hover:outline-2 hover:outline-[var(--fx-accent)] focus-visible:outline-2 focus-visible:outline-[var(--fx-accent)]"
                  style={{ background: shade(cell.dials / max) }} />
              ) : (
                <span key={hour} aria-hidden className="h-7 rounded-[4px] bg-secondary/40" />
              );
            })}
          </div>
        ))}
        <span className="flex items-end pt-2 text-xs leading-tight text-foreground/70">{words.answered}</span>
        {hours.map((hour, i) => {
          const h = byHour[i]!;
          const rate = h.dials >= 3 ? h.answered / h.dials : null;
          return (
            <span key={hour} className="flex h-12 items-end justify-center pt-2" tabIndex={rate === null ? -1 : 0} data-tip={rate === null ? undefined : rateTip(hour, h.dials, h.answered)}>
              {rate === null ? <span aria-hidden className="h-px w-2 bg-border" /> : <span className="block w-3 rounded-t-[3px]" style={{ height: `${Math.max(4, rate * 100)}%`, background: TONE.focus }} />}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** The sequential scale's key: fewer to more. */
export function ShadeKey({ fewer, more }: { fewer: string; more: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      {fewer}
      {[0.1, 0.35, 0.6, 0.85, 1].map((s) => <span key={s} aria-hidden className="size-2.5 rounded-[3px]" style={{ background: shade(s) }} />)}
      {more}
    </span>
  );
}

interface Part { key: string; label: string; count: number; tone: VizTone; href?: string; selected?: boolean; tip?: string; /** A step of the focus hue, for ordered parts. */ color?: string }

/**
 * One bar for a whole, split into its parts with a 2px gap, and the parts
 * underneath as chips that open (or filter to) their records.
 */
export function SplitBar({ parts, label }: { parts: Part[]; label: string }) {
  const total = parts.reduce((n, p) => n + p.count, 0);
  const shown = parts.filter((p) => p.count > 0);
  return (
    <div>
      <div className="flex h-3 gap-0.5" role="img" aria-label={`${label}: ${shown.map((p) => `${p.label} ${p.count}`).join(", ")}`}>
        {total === 0 ? <span className="block h-full w-full rounded-[4px] bg-secondary/60" /> : shown.map((p, i) => (
          <span key={p.key} data-tip={p.tip ?? `${p.count} · ${percent(p.count, total)}%\n${p.label}`}
            className={cx("block h-full min-w-1", i === 0 && "rounded-l-[4px]", i === shown.length - 1 && "rounded-r-[4px]", p.selected === false && "opacity-35")}
            style={{ flexGrow: p.count, background: p.color ?? TONE[p.tone] }} />
        ))}
      </div>
      <ul className="mt-3 flex flex-wrap gap-1.5">
        {parts.map((p) => {
          const body = (
            <>
              <span aria-hidden className="size-2 rounded-[2px]" style={{ background: p.color ?? TONE[p.tone] }} />
              <span className="truncate">{p.label}</span>
              <strong className="font-semibold text-foreground tabular-nums">{p.count}</strong>
              {total ? <span className="text-muted-foreground tabular-nums">{percent(p.count, total)}%</span> : null}
            </>
          );
          const cls = cx("inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs", p.selected ? "border-[var(--fx-accent)] bg-[var(--fx-accent-soft)] font-medium" : "border-border", p.count === 0 && "text-muted-foreground");
          return (
            <li key={p.key} className="min-w-0">
              {p.href ? <Link href={p.href} scroll={false} aria-current={p.selected ? "true" : undefined} className={cx(cls, "hover:bg-[var(--fx-hover,var(--fx-accent-soft))]")}>{body}</Link> : <span className={cls}>{body}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * A table whose cells are shaded by their share of the busiest cell in the
 * same column, so each column reads as "which row leads here". The count is
 * printed in every cell; each opens its records.
 */
export function Matrix({ rows, columns, hrefFor, tipFor, head }: {
  rows: Array<{ key: string; label: string; total: number; cells: Record<string, number> }>;
  columns: Array<{ key: string; label: string }>;
  hrefFor: (row: string, column: string) => string | undefined;
  tipFor: (row: string, column: string, n: number) => string;
  head: string;
}) {
  const colMax = new Map(columns.map((c) => [c.key, Math.max(1, ...rows.map((r) => r.cells[c.key] ?? 0))]));
  return (
    <div className="max-h-[420px] overflow-auto overscroll-contain">
      <table className="w-full min-w-[560px] table-fixed border-separate border-spacing-0.5 text-sm">
        <colgroup>
          <col className="w-36 sm:w-44" />
          {columns.map((c) => <col key={c.key} />)}
        </colgroup>
        <thead className="sticky top-0 z-10 bg-card">
          <tr>
            <th scope="col" className="px-2 py-2 text-left text-xs font-semibold text-muted-foreground">{head}</th>
            {columns.map((c) => <th key={c.key} scope="col" className="px-1 py-2 text-center text-xs leading-tight font-semibold text-muted-foreground">{c.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <th scope="row" className="max-w-48 truncate px-2 py-1 text-left font-medium" title={row.label}>{row.label}</th>
              {columns.map((c) => {
                const n = row.cells[c.key] ?? 0;
                const href = n ? hrefFor(row.key, c.key) : undefined;
                const style = n ? { background: shade((n / colMax.get(c.key)!) * 0.62) } : undefined;
                const cls = cx("block rounded-[4px] py-1.5 text-center tabular-nums", n ? "font-semibold text-foreground" : "bg-secondary/40 text-muted-foreground/70");
                return (
                  <td key={c.key} className="p-0">
                    {href ? (
                      <Link href={href} data-tip={tipFor(row.key, c.key, n)} className={cx(cls, "hover:outline-2 hover:outline-[var(--fx-accent)]")} style={style}>{n}</Link>
                    ) : (
                      <span className={cls} style={style} data-tip={n ? tipFor(row.key, c.key, n) : undefined}>{n || "·"}</span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * One dot per record on two counts of the same thing (messages we sent across,
 * messages they sent back), one scale on both axes, with the line where the
 * two are equal. Above it they write more than we do; below it we are talking
 * to ourselves.
 */
export function Scatter({ points, xLabel, yLabel, evenLabel }: {
  /** `weight`: how many records share the spot; the dot grows with it. */
  points: Array<{ key: string; x: number; y: number; weight?: number; href?: string; tip: string; label?: string }>;
  xLabel: string;
  yLabel: string;
  evenLabel: string;
}) {
  const max = Math.max(1, ...points.flatMap((p) => [p.x, p.y]));
  const ticks = niceTicks(max, 4, true);
  const top = ticks.at(-1) ?? max;
  const pos = (v: number) => (v / top) * 100;
  return (
    <div className="flex gap-2">
      <span className="flex w-4 shrink-0 items-center justify-center text-xs text-foreground/70 [writing-mode:vertical-rl] rotate-180">{yLabel}</span>
      <div className="min-w-0 flex-1">
        <div className="relative ml-6 aspect-[16/9] max-h-[320px] w-[calc(100%-1.5rem)] border-b border-l border-border">
          {ticks.map((t) => (
            <span key={t} aria-hidden className="absolute inset-x-0 border-t border-border/50" style={{ bottom: `${pos(t)}%` }}>
              <span className="absolute -left-6 w-5 -translate-y-1/2 text-right text-xs text-foreground/70 tabular-nums">{t}</span>
            </span>
          ))}
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden>
            <line x1="0" y1="100" x2="100" y2="0" stroke="var(--viz-rest)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
          </svg>
          {ticks.map((t) => (
            <span key={`x${t}`} aria-hidden className="absolute -bottom-5 -translate-x-1/2 text-xs text-foreground/70 tabular-nums" style={{ left: `${pos(t)}%` }}>{t}</span>
          ))}
          <span className="absolute top-2 right-2 rounded bg-card px-1 text-xs text-muted-foreground">{evenLabel}</span>
          {points.map((p) => {
            const size = 10 + Math.round(Math.sqrt(Math.max(0, (p.weight ?? 1) - 1)) * 5);
            const dot = <span className="block shrink-0 rounded-full ring-2 ring-card" style={{ width: size, height: size, background: TONE.focus }} />;
            const cls = "absolute flex size-6 -translate-x-1/2 translate-y-1/2 items-center justify-center rounded-full hover:bg-[var(--fx-hover,var(--fx-accent-soft))]";
            const style = { left: `${pos(p.x)}%`, bottom: `${pos(p.y)}%` };
            return (
              <span key={p.key} className="contents">
                {p.href ? <Link href={p.href} data-tip={p.tip} aria-label={p.tip.split("\n").join(", ")} className={cls} style={style}>{dot}</Link>
                  : <span tabIndex={0} data-tip={p.tip} className={cls} style={style}>{dot}</span>}
                {/* On a phone a name right of the middle reads leftward from its dot, or the card cut it off. */}
                {p.label ? <span className={`pointer-events-none absolute max-w-32 -translate-y-1/2 truncate pl-3 text-xs text-foreground/80 ${pos(p.x) > 55 ? "max-sm:-translate-x-full max-sm:pr-3 max-sm:pl-0" : ""}`} style={{ left: `${pos(p.x)}%`, bottom: `${pos(p.y)}%` }}>{p.label}</span> : null}
              </span>
            );
          })}
        </div>
        <p className="mt-7 ml-6 flex items-center gap-1 text-xs text-foreground/70">{xLabel}<MoveRight size={12} aria-hidden /></p>
      </div>
    </div>
  );
}
