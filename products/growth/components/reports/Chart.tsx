"use client";

import { dayWords } from "@/lib/time/words";
import { groupWords } from "@/lib/reports/words";
import { SubHead } from "@/packages/brand/react/Card";
import { ServiceMark } from "@/packages/brand/react/ServiceMark";
import { markOf } from "@/components/reports/ReportTable";
import { ChartFrame } from "@/packages/brand/react/ChartFrame";
import { BarChart } from "@/packages/brand/react/Charts";
import { FluidBarList, FluidStackBar } from "@/packages/brand/react/FluidCharts";
import type { Mark } from "@/lib/analytics/notes";
import type { Answer } from "@/lib/reports/query";
import type { ReportChart } from "@/lib/db/schema/reports";

/**
 * Every value is the table's own, so the chart and the table cannot disagree. Over time counts zeros
 * too.
 */

const DAY = 86_400_000;
// Four named series and Others: the library draws at most five, a table past that.
const TOP_SERIES = 4;
const TOP_STACKS = 8;
const TOP_PARTS = 6;
const axisDay = (d: string) => dayWords(d, { axis: true });
const labelOf = (v: unknown, column?: { id: string; label: string }) => groupWords(column, v);

/** Keyed as the engine keys them (the day, the week's Monday, the month's first). */
function buckets(range: { from: string; to: string }, by: string): string[] {
  const out: string[] = [];
  const end = Date.parse(`${range.to}T00:00:00Z`);
  for (let t = Date.parse(`${range.from}T00:00:00Z`); t <= end; t += DAY) {
    const d = new Date(t);
    const key = by === "month" ? `${d.toISOString().slice(0, 7)}-01` : by === "week" ? new Date(t - ((d.getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10) : d.toISOString().slice(0, 10);
    if (out.at(-1) !== key) out.push(key);
  }
  return out;
}

export function ReportChartView({
  chart,
  answer,
  groupBy,
  label,
  marks = [],
}: {
  chart: ReportChart;
  answer: Pick<Answer, "columns" | "rows" | "range" | "money">;
  groupBy: readonly string[];
  label: string;
  marks?: ReadonlyArray<Pick<Mark, "day" | "label" | "kind">>;
}) {
  const first = answer.columns.findIndex((c) => c.role === "measure");
  if (chart === "none" || first < 0 || !answer.rows.length) return null;
  const value = (cells: ReadonlyArray<unknown>) => Number(cells[first] ?? 0);
  const measure = answer.columns[first]!.label;

  if (chart === "bars") {
    return <FluidBarList share limit={12} rows={answer.rows.map((r) => ({ label: labelOf(r.cells[0], answer.columns[0]), value: value(r.cells) }))} emptyLabel="Nothing in this period." />;
  }

  if (chart === "time") {
    const keys = buckets(answer.range, groupBy[0]!);
    const at = new Map(keys.map((k, i) => [k, i]));
    const totals = new Map<string, number>();
    for (const r of answer.rows) {
      const s = groupBy.length > 1 ? labelOf(r.cells[1], answer.columns[1]) : measure;
      totals.set(s, (totals.get(s) ?? 0) + value(r.cells));
    }
    const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([s]) => s);
    const named = ranked.slice(0, TOP_SERIES);
    const series = new Map(named.map((s) => [s, keys.map(() => 0)]));
    const rest = keys.map(() => 0);
    for (const r of answer.rows) {
      const i = at.get(String(r.keys?.[0] ?? ""));
      if (i === undefined) continue;
      const s = groupBy.length > 1 ? labelOf(r.cells[1], answer.columns[1]) : measure;
      const into = series.get(s) ?? rest;
      into[i] = (into[i] ?? 0) + value(r.cells);
    }
    const all = [...[...series.entries()].map(([s, values]) => ({ label: s, values })), ...(ranked.length > TOP_SERIES ? [{ label: "Others", values: rest, tone: "neutral" as const }] : [])];
    // The engine moved each earlier bucket to the same place in this period.
    if (groupBy.length === 1 && answer.rows.some((r) => r.before)) {
      const was = keys.map(() => 0);
      for (const r of answer.rows) {
        const i = at.get(String(r.keys?.[0] ?? ""));
        if (i !== undefined) was[i] = Number(r.before?.[0] ?? 0);
      }
      all.push({ label: `${measure}, the period compared`, values: was, tone: "neutral" as const });
    }
    const under = marks.flatMap((m) => {
      const i = at.get(buckets({ from: m.day, to: m.day }, groupBy[0]!)[0]!);
      return i === undefined ? [] : [{ at: i + 0.5, label: m.label, kind: m.kind }];
    });
    return (
      <ChartFrame height={260}>
        {(width) => <BarChart label={label} width={width} height={260} tableView="hidden" integer={!answer.money} stacked={groupBy.length > 1} categories={keys.map(axisDay)} series={all} marks={under} />}
      </ChartFrame>
    );
  }

  const order: string[] = [];
  const bars = new Map<string, Map<string, number>>();
  const marked = new Map<string, ReturnType<typeof markOf>>();
  const partTotals = new Map<string, number>();
  for (const r of answer.rows) {
    const bar = labelOf(r.cells[0], answer.columns[0]);
    const part = labelOf(r.cells[1], answer.columns[1]);
    if (!bars.has(bar)) {
      if (order.length >= TOP_STACKS) continue;
      order.push(bar);
      bars.set(bar, new Map());
      marked.set(bar, markOf(answer.columns[0]!, r.cells[0] ?? null));
    }
    bars.get(bar)!.set(part, (bars.get(bar)!.get(part) ?? 0) + value(r.cells));
    partTotals.set(part, (partTotals.get(part) ?? 0) + value(r.cells));
  }
  const parts = [...partTotals.entries()].sort((a, b) => b[1] - a[1]).map(([p]) => p);
  const shown = parts.slice(0, TOP_PARTS);
  return (
    <div className="growth-report-stacks">
      {order.map((bar) => {
        const of = bars.get(bar)!;
        const others = [...of.entries()].filter(([p]) => !shown.includes(p)).reduce((n, [, v]) => n + v, 0);
        return (
          <section key={bar} aria-label={bar}>
            <SubHead>
              {marked.get(bar) ? (
                <span className="growth-report-marked">
                  <ServiceMark service={marked.get(bar)!} />
                  {bar}
                </span>
              ) : (
                bar
              )}
            </SubHead>
            <FluidStackBar
              parts={[
                // Each part keeps its colour on every bar; a part a bar does not hold is left out of its legend.
                ...shown.flatMap((p, i) => (of.get(p) ? [{ key: p, label: p, value: of.get(p)!, tone: `report-part-${i + 1}` }] : [])),
                ...(others ? [{ key: "others", label: "Others", value: others, tone: "neutral" }] : []),
              ]}
            />
          </section>
        );
      })}
    </div>
  );
}
