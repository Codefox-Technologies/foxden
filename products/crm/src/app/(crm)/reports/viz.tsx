import type { ReactNode } from "react";
import Link from "next/link";
import { CalendarRange, CircleDot, TrendingDown, TrendingUp } from "lucide-react";
import { niceTicks } from "@codefox/shared/charts/geometry";
import { cx } from "@/components/ui";
import { rem } from "@/lib/utils";

/**
 * Reports' pictures, in the `--viz-*` roles (globals.css): `focus` for what the picture is about, in the
 * hue of its card's family (`data-viz`), `rest` for everything else, `good` and `bad` only for a win or a
 * loss. Every mark carries a `data-tip` for the hover layer (chart-tip.tsx) and links to its records.
 * Local rather than in packages/brand: no second product draws these. `SplitBar` is nearest to
 * `FluidStackBar`, but its parts are also filter chips.
 */

export type VizTone = "focus" | "pipeline" | "rest" | "faint" | "good" | "bad";
export const TONE: Record<VizTone, string> = {
  focus: "var(--viz-focus)",
  pipeline: "var(--viz-pipeline)",
  rest: "var(--viz-rest)",
  faint: "color-mix(in srgb, var(--viz-rest) 45%, var(--card))",
  good: "var(--viz-good)",
  bad: "var(--viz-bad)",
};

/** 0 is a faint wash, 1 the full colour. */
export const shade = (share: number) => `color-mix(in srgb, var(--viz-focus) ${Math.round(12 + 88 * Math.max(0, Math.min(1, share)))}%, var(--card))`;

export const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : null);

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
 * The hollow dot is the stretch before, the filled one these dates. Each row is on its own scale, so both
 * ends are printed.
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

export interface DayColumn {
  key: string;
  label: string;
  weekend?: boolean;
  netNew: number;
  toPipeline: number;
  /** Counted in neither: drawn lightest, on top. */
  unattributed?: number;
  href?: string;
  tip: string;
}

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
 * On the business clock. Hours with fewer than three dials leave the answered strip empty rather than
 * claim a rate off one call.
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

export function ShadeKey({ fewer, more }: { fewer: string; more: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      {fewer}
      {[0.1, 0.35, 0.6, 0.85, 1].map((s) => <span key={s} aria-hidden className="size-2.5 rounded-[3px]" style={{ background: shade(s) }} />)}
      {more}
    </span>
  );
}

interface Part { key: string; label: string; count: number; tone: VizTone; href?: string; selected?: boolean; tip?: string; color?: string }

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
