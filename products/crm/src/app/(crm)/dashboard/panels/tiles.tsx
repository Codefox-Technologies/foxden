import type { ReactNode } from "react";
import { Gauge, Layers, Percent, PhoneCall, Scale, Sparkles, Target, Trophy } from "lucide-react";
import { businessMonth } from "@/common/business-days";
import { formatCentimes } from "@/common/money";
import type { OutboundCalls } from "@/modules/reporting/outbound-calls";
import type {
  ForecastMonth,
  PipelineByStage,
  PipelineForecastComparison,
  RevenueKpis,
  TargetProgress,
} from "@/modules/reporting/service";
import { FluidSpark } from "@brand/react/FluidCharts";
import { chartCurrency, heroMonths } from "../forecast";
import { Meter, Metric, SplitBar } from "../viz";
import { moneyLine, pctLabel } from "./format";

/**
 * The dashboard's figures: what closed and how the team is tracking, then
 * what is still open. Each one is a cell: the number is the fact, the line
 * under it is how we got here. The built-in page sets them in strips; a
 * dashboard draws one alone in a `MetricCard`. `aside` is the clock a figure
 * standing alone says it reads.
 */

interface Cell {
  aside?: ReactNode;
}

/** Closed revenue over `from`–`to`, with its months as a spark in the chart's currency. */
export function ClosedRevenuePanel({
  kpis,
  forecast,
  currency,
  from,
  to,
  period,
  periodLabel,
  aside,
}: Cell & {
  kpis: RevenueKpis;
  forecast: ForecastMonth[];
  /** The chart currency the reader asked for, if any. */
  currency?: string;
  from: Date;
  to: Date;
  period: number;
  /** What the period is called where it is not the last N days: a dashboard's "This month". */
  periodLabel?: string;
}) {
  const { hero: heroCurrency } = chartCurrency(forecast, currency);
  // Every month of the window, zeros where it has nothing in this currency.
  const chartMonths = heroMonths(forecast, heroCurrency);
  // The tile's number is closed revenue over the selected period, so its spark
  // has to be drawn over the same months or it is a 30-day figure under a
  // seven-month line. The forecast spine only reaches three months back, so a
  // period starting before it gets no spark at all rather than a short one
  // drawn as though it were the whole window.
  const windowFrom = businessMonth(from);
  const thisMonth = businessMonth(to);
  const wonByMonth =
    windowFrom >= (forecast[0]?.month ?? "9999-99")
      ? chartMonths
          .filter((m) => m.month >= windowFrom && m.month <= thisMonth)
          .map((m) => Number(m.closedWonCentimes))
      : [];
  return (
    <Metric
      label="Closed revenue"
      icon={Trophy}
      tone="good"
      aside={aside}
      value={moneyLine(kpis.closedRevenue)}
      hint={
        wonByMonth.length > 1 && heroCurrency
          ? `${periodLabel ?? `last ${period} days`} · line in ${heroCurrency}`
          : (periodLabel ?? `last ${period} days`)
      }
    >
      {wonByMonth.length > 1 ? (
        <div className="mt-3 -mb-1">
          <FluidSpark values={wonByMonth} tone="success" label="Closed revenue trend" />
        </div>
      ) : null}
    </Metric>
  );
}

export function WinRatePanel({ kpis, aside }: Cell & { kpis: RevenueKpis }) {
  return (
    <Metric
      label="Win rate"
      icon={Percent}
      aside={aside}
      value={pctLabel(kpis.winRatePct, 1)}
      hint={kpis.wonCount + kpis.lostCount === 0 ? "no closed deals in this window" : undefined}
    >
      {/* The split IS the percentage, so it is a bar, and its chips keep both figures. */}
      {kpis.wonCount + kpis.lostCount > 0 ? (
        <div className="mt-3">
          <SplitBar
            label="Win rate"
            parts={[
              { key: "won", label: "Won", count: kpis.wonCount, tone: "good" },
              { key: "lost", label: "Lost", count: kpis.lostCount, tone: "bad" },
            ]}
          />
        </div>
      ) : null}
    </Metric>
  );
}

/** One decimal, as the Overview and Reports' Calls tab print a rate. */
const callRate = (rate: number | null) => (rate === null ? "—" : `${Math.round(rate * 1000) / 10}%`);

/**
 * Outreach calls answered out of those made (`outboundCalls`), the figure
 * Reports' Calls tab prints for the same dates and rep, and with a comparison
 * its change in points against the period before.
 */
export function ConnectRatePanel({
  calls,
  previous,
  aside,
  label = "Connect rate",
  seconds,
}: Cell & { calls: OutboundCalls; previous?: OutboundCalls; /** The widget's own title on a dashboard. */ label?: string; /** connected_call_seconds, said in the hint. */ seconds?: number }) {
  const change =
    previous && calls.connectRate !== null && previous.connectRate !== null
      ? Math.round((calls.connectRate - previous.connectRate) * 100)
      : null;
  return (
    <Metric
      label={label}
      icon={PhoneCall}
      aside={aside}
      value={callRate(calls.connectRate)}
      {...(previous ? { delta: { value: change, suffix: " pts" } } : {})}
      hint={[
        calls.made ? `${calls.connected} of ${calls.made} outreach calls answered` : "no outreach calls in this window",
        previous ? `period before ${callRate(previous.connectRate)}` : null,
        seconds !== undefined ? `a conversation from ${seconds} s of talk` : null,
      ]
        .filter(Boolean)
        .join(" · ")}
    />
  );
}

export function AvgDealSizePanel({ kpis, aside }: Cell & { kpis: RevenueKpis }) {
  return <Metric label="Avg deal size" icon={Scale} aside={aside} value={moneyLine(kpis.avgDealSize)} hint="of the deals we won" />;
}

export function TeamAttainmentPanel({ targets, aside }: Cell & { targets: TargetProgress }) {
  // One figure per team currency, joined the way moneyLine joins money: there
  // is no rate to fold an AED target into a USD one.
  return (
    <Metric
      label="Team attainment"
      icon={Target}
      aside={aside}
      value={targets.team ? targets.teamByCurrency.map((t) => pctLabel(t.attainmentPct, 1)).join(" · ") : "—"}
      hint={
        targets.team
          ? targets.teamByCurrency
              .map((t) => `${formatCentimes(t.closedCentimes, t.currency)} of ${formatCentimes(t.targetCentimes, t.currency)}`)
              .join(" · ")
          : "no target set"
      }
      href="/settings/targets"
    >
      {targets.team ? (
        <div className="mt-3 space-y-1.5">
          {targets.teamByCurrency.map((t) => (
            <Meter key={t.currency} pct={t.attainmentPct} met={(t.attainmentPct ?? 0) >= 100} label={`${pctLabel(t.attainmentPct, 1)}\n${t.currency} target`} />
          ))}
        </div>
      ) : null}
    </Metric>
  );
}

export function OpenPipelinePanel({ pipeline, aside }: Cell & { pipeline: PipelineByStage }) {
  return (
    <Metric
      label="Open pipeline"
      icon={Layers}
      aside={aside}
      value={moneyLine(pipeline.totalOpen)}
      hint="everything still in play"
      href="/deals"
    />
  );
}

export function WeightedPipelinePanel({ pipeline, aside }: Cell & { pipeline: PipelineByStage }) {
  return (
    <Metric
      label="Weighted pipeline"
      icon={Gauge}
      aside={aside}
      value={moneyLine(pipeline.totalWeighted)}
      hint="after each stage's probability"
    />
  );
}

/** The open pipeline as the AI weighs it. An AI panel: the page draws it only while AI is on. */
export function ClaudePipelinePanel({ comparison, aside }: Cell & { comparison: PipelineForecastComparison }) {
  return (
    <Metric
      label="AI pipeline"
      icon={Sparkles}
      family="ai"
      aside={aside}
      value={moneyLine(comparison.claudePredictedValues)}
      hint={`${comparison.predictionCoveragePct}% of open deals scored`}
    >
      <div className="mt-3">
        <Meter pct={comparison.predictionCoveragePct} label={`${comparison.predictionCoveragePct}%\nof open deals scored`} />
      </div>
    </Metric>
  );
}
