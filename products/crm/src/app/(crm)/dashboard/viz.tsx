import type { ComponentType, ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { Card, cx } from "@/components/ui";
import type { VizFamily } from "@/common/tones";
import { FluidDelta } from "@brand/react/FluidCharts";
import { barFraction, niceTicks } from "@codefox/shared/charts/geometry";
import { rem } from "@/lib/utils";
import { CardHead } from "../reports/report-ui";
import { TONE, type VizTone } from "../reports/viz";

/**
 * Sales performance and the dashboards in Reports' idiom: cards with a ruled
 * head that says which clock they read, metric strips with the accent rule
 * on top, and bars in Reports' colours (`--viz-*`: the accent for what a
 * picture is about, grey for the rest, green and red only for a win or a
 * loss). The pictures Reports already draws are Reports' own (reports/viz.tsx),
 * used from there; these are the shapes only a dashboard needs.
 */

export { ChangeRows, Clock, Legend, SplitBar, TONE } from "../reports/viz";
export { ChartTips } from "../reports/chart-tip";
export { datesLabel } from "../reports/params";

type Icon = ComponentType<{ size?: number; className?: string; "aria-hidden"?: boolean }>;

/** A panel: a card with a ruled head (an icon, a title, the clock and the links) over its body. */
export function Panel({
  icon,
  title,
  aside,
  className,
  bodyClassName = "px-5 py-5",
  family,
  children,
}: {
  icon?: Icon;
  title: ReactNode;
  aside?: ReactNode;
  className?: string;
  bodyClassName?: string;
  /** What its charts measure, when it is not the pipeline: they wear that family's hue. */
  family?: VizFamily;
  children: ReactNode;
}) {
  return (
    <Card data-viz={family} className={cx("overflow-hidden", className)}>
      <CardHead icon={icon} title={title} aside={aside} />
      <div className={bodyClassName}>{children}</div>
    </Card>
  );
}

/** What sits on the right of a head: the clock, then a word or a link. */
export function Aside({ children }: { children: ReactNode }) {
  return <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">{children}</span>;
}

/** A link out of a card's head, to the list or the setting behind it. */
export function OutLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="inline-flex items-center gap-1 text-xs font-medium text-accent-700 hover:underline">
      {children}
      <ArrowUpRight size={14} aria-hidden />
    </Link>
  );
}

/**
 * One figure of a strip: an icon and its name, the number, how we got there.
 * A figure that opens something says so with the arrow and the hover.
 */
export function Metric({
  label,
  icon: Icon,
  value,
  hint,
  href,
  tone,
  aside,
  delta,
  family,
  children,
}: {
  label: string;
  icon: Icon;
  value: ReactNode;
  hint?: ReactNode;
  href?: string;
  /** A win reads green and a loss red; anything else wears the accent. */
  tone?: "good" | "bad";
  /** Under it: the clock, on a figure that stands alone on a dashboard. */
  aside?: ReactNode;
  /** Its change against the period before, beside the number. */
  delta?: { value: number | null; suffix?: string };
  /** What it counts, when it is not the pipeline: its icon and any bar under it wear that family's hue. */
  family?: VizFamily;
  children?: ReactNode;
}) {
  const body = (
    <>
      {/* A long name wraps to two lines, the whole of it on hover (Corwin: "Pipeline expected to close thi…"). */}
      <div className="flex min-w-0 items-start gap-2 text-sm text-muted-foreground">
        <Icon
          size={16}
          aria-hidden
          className={cx("mt-0.5 shrink-0", tone === "good" ? "text-success-700" : tone === "bad" ? "text-danger-700" : "text-[var(--viz-focus)]")}
        />
        <span className="line-clamp-2 min-w-0" title={label}>{label}</span>
        {href ? <ArrowUpRight size={14} aria-hidden className="mt-0.5 shrink-0 text-accent-700" /> : null}
      </div>
      {/* A count is grouped here once, as StatCard did, so 12480 reads 12,480. */}
      <div className="mt-3 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <span className="text-2xl font-semibold tracking-tight tabular-nums [overflow-wrap:anywhere] max-sm:text-xl">
          {typeof value === "number" ? value.toLocaleString("en-GB") : value}
        </span>
        {delta ? <FluidDelta value={delta.value} suffix={delta.suffix} /> : null}
      </div>
      {hint ? <div className="mt-1.5 text-xs text-muted-foreground">{hint}</div> : null}
      {children}
      {aside ? <div className="mt-3 flex flex-wrap gap-1.5">{aside}</div> : null}
    </>
  );
  const cls = "block h-full min-w-0 p-4";
  return href ? (
    <Link href={href} data-viz={family} className={cx(cls, "hover:bg-[var(--fx-hover,var(--fx-accent-soft))] focus-visible:bg-[var(--fx-accent-soft)]")}>
      {body}
    </Link>
  ) : (
    <div data-viz={family} className={cls}>{body}</div>
  );
}

/** Tailwind writes only classes it can see. */
const STRIP_COLUMNS = ["", "lg:grid-cols-1", "lg:grid-cols-2", "lg:grid-cols-3", "lg:grid-cols-4"];

/** A row of figures under one head, with the accent rule on top: two to a row on a phone. */
export function MetricStrip({
  icon,
  title,
  aside,
  count,
  children,
}: {
  icon?: Icon;
  title: ReactNode;
  aside?: ReactNode;
  /** How many figures it holds, for its columns. */
  count: number;
  children: ReactNode;
}) {
  return (
    <Card className="overflow-hidden border-t-2 border-t-[var(--viz-focus)]">
      <CardHead icon={icon} title={title} aside={aside} />
      <div className={cx("grid grid-cols-2 [&>*]:border-border lg:[&>*]:border-r lg:[&>*:last-child]:border-r-0", STRIP_COLUMNS[count])}>
        {children}
      </div>
    </Card>
  );
}

/** One figure standing alone, as a dashboard widget: the strip's card around a single figure, its rule in the figure's family hue. */
export function MetricCard({ family, children }: { family?: VizFamily; children: ReactNode }) {
  return <Card data-viz={family} className="h-full overflow-hidden border-t-2 border-t-[var(--viz-focus)]">{children}</Card>;
}

interface ValueBar {
  key: string;
  label: ReactNode;
  value: number;
  /** The part of it that counts most, drawn in the accent over a grey bar: the weighted value of the open. */
  part?: number;
  valueLabel: ReactNode;
  meta?: ReactNode;
  href?: string;
  /** The hover's text: the value first, then what it is. */
  tip: string;
  /** A bar drawn whole: the accent unless it says it is a win or a loss. */
  tone?: VizTone;
}

/**
 * Bars on one scale, one a row: a count or an amount drawn whole in the
 * accent, or a total in grey with the part of it that counts (the weighted
 * value) in the accent inside it. Each row with records behind it opens them.
 */
export function ValueBars({ rows, max }: { rows: ValueBar[]; /** A fixed end of the scale, for percentages. */ max?: number }) {
  if (rows.length === 0) return null;
  const scale = max ?? Math.max(1, ...rows.map((r) => r.value));
  const width = (n: number) => `${Math.max(0, Math.min(100, (n / scale) * 100))}%`;
  return (
    <ul className="space-y-1">
      {rows.map((row) => {
        const body = (
          <>
            <span className="flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 truncate">{row.label}</span>
              <span className="shrink-0 font-semibold tabular-nums">{row.valueLabel}</span>
            </span>
            <span aria-hidden className="relative mt-1.5 block h-3 rounded-[4px] bg-secondary/60">
              {row.value > 0 ? (
                <span
                  className="absolute inset-y-0 left-0 min-w-1 rounded-[4px]"
                  style={{ width: width(row.value), background: row.part === undefined ? TONE[row.tone ?? "focus"] : TONE.rest }}
                />
              ) : null}
              {row.part !== undefined && row.part > 0 ? (
                <span className="absolute inset-y-0 left-0 min-w-1 rounded-[4px]" style={{ width: width(row.part), background: TONE.focus }} />
              ) : null}
            </span>
            {row.meta ? <span className="mt-1 block text-xs text-muted-foreground">{row.meta}</span> : null}
          </>
        );
        const cls = "block rounded-lg px-2 py-1.5";
        return (
          <li key={row.key} className="-mx-2">
            {row.href ? (
              <Link href={row.href} data-tip={row.tip} className={cx(cls, "hover:bg-[var(--fx-hover,var(--fx-accent-soft))] focus-visible:bg-[var(--fx-accent-soft)]")}>
                {body}
              </Link>
            ) : (
              <div data-tip={row.tip} tabIndex={0} className={cls}>
                {body}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** A share of a whole on a rail capped at its end: the accent, or green for a target that is met. */
export function Meter({ pct, label, met }: { pct: number | null; label: string; met?: boolean }) {
  return (
    <span aria-hidden data-tip={label} className="block h-2 overflow-hidden rounded-[4px] bg-secondary/60">
      <span
        className="block h-full rounded-[4px]"
        style={{ width: `${Math.min(100, Math.max(0, pct ?? 0))}%`, background: met ? TONE.good : TONE.focus }}
      />
    </span>
  );
}

/**
 * The records behind the points of a picture that draws no links of its own
 * (a line, columns, or the steps a funnel leaves out), each a chip that opens them.
 */
export function RecordLinks({ label, links }: { label: string; links: Array<{ key: string; text: ReactNode; href: string }> }) {
  if (links.length === 0) return null;
  return (
    <ul aria-label={label} className="mt-4 flex flex-wrap gap-1.5 border-t border-border pt-3">
      {links.map((link) => (
        <li key={link.key} className="min-w-0">
          <Link
            href={link.href}
            className="inline-flex max-w-full items-center gap-1 rounded-full border border-border px-2.5 py-1 text-xs tabular-nums text-muted-foreground hover:bg-[var(--fx-hover,var(--fx-accent-soft))] hover:text-accent-700"
          >
            <span className="truncate">{link.text}</span>
            <ArrowUpRight size={12} aria-hidden className="shrink-0" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * The categorical set (globals.css `--viz-cat-1…8`): one hue a part of a
 * whole split into separate kinds of thing, the folded rest grey.
 */
export const partColor = (i: number, other?: boolean) => (other ? TONE.rest : `var(--viz-cat-${(i % 8) + 1})`);

interface Slice {
  key: string;
  label: ReactNode;
  value: number;
  valueLabel: string;
  href?: string;
  tip: string;
  color: string;
}

/**
 * A whole in its parts as a ring, the total in its middle and the parts
 * beside it with their values and shares, each opening its records (Corwin,
 * a pie on a dashboard). A part at or below zero is listed, not drawn.
 */
export function Donut({ slices, label, total }: { slices: Slice[]; label: string; total: string }) {
  const whole = slices.reduce((n, s) => n + Math.max(0, s.value), 0);
  const share = (s: Slice) => (whole ? (Math.max(0, s.value) / whole) * 100 : 0);
  let from = 0;
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-4">
      <svg viewBox="0 0 42 42" className="size-36 shrink-0" role="img" aria-label={`${label}: ${total}`}>
        <circle cx="21" cy="21" r="16" fill="none" stroke="var(--secondary)" strokeWidth="6" />
        <g transform="rotate(-90 21 21)">
          {slices.map((s) => {
            const part = share(s);
            const start = from;
            from += part;
            // A hairline between neighbours, so two close hues still read as two parts.
            const gap = part > 1 && part < 100 ? 0.6 : 0;
            return part > 0 ? (
              <circle
                key={s.key}
                cx="21"
                cy="21"
                r="16"
                fill="none"
                stroke={s.color}
                strokeWidth="6"
                pathLength={100}
                strokeDasharray={`${part - gap} ${100 - part + gap}`}
                strokeDashoffset={-start}
                data-tip={s.tip}
              />
            ) : null;
          })}
        </g>
        <text x="21" y="21" textAnchor="middle" dominantBaseline="central" className="fill-foreground font-semibold" style={{ fontSize: Math.min(6, 44 / Math.max(1, total.length)) }}>
          {total}
        </text>
      </svg>
      <ul className="min-w-0 flex-1 basis-48 space-y-0.5 text-sm">
        {slices.map((s) => {
          const body = (
            <>
              <span aria-hidden className="size-2.5 shrink-0 rounded-[3px]" style={{ background: s.color }} />
              <span className="min-w-0 flex-1 truncate">{s.label}</span>
              <span className="shrink-0 font-semibold tabular-nums">{s.valueLabel}</span>
              <span className="w-10 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{Math.round(share(s))}%</span>
            </>
          );
          const cls = "flex items-center gap-2 rounded-lg px-2 py-1";
          return (
            <li key={s.key} className="-mx-2">
              {s.href ? (
                <Link href={s.href} data-tip={s.tip} className={cx(cls, "hover:bg-[var(--fx-hover,var(--fx-accent-soft))] focus-visible:bg-[var(--fx-accent-soft)]")}>
                  {body}
                </Link>
              ) : (
                <div data-tip={s.tip} className={cls}>
                  {body}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * Columns split by a second grouping, one stack a group and one hue a part,
 * on a scale ruled at round numbers (as `Columns` is), with the legend above
 * (Corwin: a second grouping).
 */
export function StackedColumns({
  groups,
  parts,
  format,
  integer,
  label,
  height = 160,
}: {
  groups: Array<{ key: string; label: string; values: number[] }>;
  parts: Array<{ label: string; color: string }>;
  format: (value: number) => string;
  integer?: boolean;
  label: string;
  height?: number;
}) {
  const totals = groups.map((g) => g.values.reduce((a, b) => a + Math.max(0, b), 0));
  const ticks = niceTicks(Math.max(0, ...totals), 4, integer);
  const ceiling = ticks[ticks.length - 1] ?? 0;
  if (groups.length === 0 || ceiling <= 0) return null;
  return (
    <div>
      <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 pb-3 text-xs text-foreground/70">
        {parts.map((p) => (
          <li key={p.label} className="flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-2 rounded-[2px]" style={{ background: p.color }} />
            {p.label}
          </li>
        ))}
      </ul>
      <div className="flex gap-3" role="img" aria-label={label}>
        <ul className="flex shrink-0 flex-col-reverse justify-between text-[10px] tabular-nums text-foreground/70" style={{ height: rem(height) }}>
          {ticks.map((t) => (
            <li key={t} className="leading-none">
              {format(t)}
            </li>
          ))}
        </ul>
        <div className="min-w-0 flex-1 overflow-x-auto">
          <div className="relative flex items-end justify-between gap-2 border-b border-border" style={{ height: rem(height), minWidth: `${groups.length * 22}px` }}>
            <div aria-hidden className="pointer-events-none absolute inset-0 flex flex-col-reverse justify-between">
              {ticks.map((t) => (
                <span key={t} className="block border-t border-border/50" />
              ))}
            </div>
            {groups.map((g, gi) => (
              <div key={g.key} className="relative flex h-full min-w-0 flex-1 flex-col-reverse items-center">
                {g.values.map((v, i) =>
                  v > 0 ? (
                    <span
                      key={i}
                      className={cx("block w-full max-w-6", i === g.values.findLastIndex((x) => x > 0) && "rounded-t-[3px]")}
                      style={{ height: `${barFraction(v, ceiling) * 100}%`, background: parts[i]?.color, minHeight: 2 }}
                      data-tip={`${format(v)}\n${g.label} · ${parts[i]?.label ?? ""}\n${format(totals[gi]!)} in all`}
                    />
                  ) : null,
                )}
              </div>
            ))}
          </div>
          <div className="flex justify-between gap-2 pt-1.5" style={{ minWidth: `${groups.length * 22}px` }}>
            {groups.map((g) => (
              <span key={g.key} className="min-w-0 flex-1 truncate text-center text-[10px] text-foreground/70">
                {g.label}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
