import type { ReactNode } from "react";
import { Gauge, Layers, Percent, PhoneCall, Scale, Target, Trophy } from "lucide-react";
import { businessMonth } from "@/common/business-days";
import { formatCentimes } from "@/common/money";
import type { OutboundCalls } from "@/modules/reporting/outbound-calls";
import type {
  ForecastMonth,
  PipelineByStage,
  RevenueKpis,
  TargetProgress,
} from "@/modules/reporting/service";
import { FluidSpark } from "@brand/react/FluidCharts";
import { chartCurrency, heroMonths } from "../forecast";
import { Meter, Metric, SplitBar } from "../viz";
import { moneyLine, pctLabel } from "./format";

interface Cell {
  aside?: ReactNode;
}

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
  /** What the period is called where it is not the last N days. */
  periodLabel?: string;
}) {
  const { hero: heroCurrency } = chartCurrency(forecast, currency);
  // Every month of the window, zeros where it has nothing in this currency.
  const chartMonths = heroMonths(forecast, heroCurrency);
  // The spark covers the same months as the number. The forecast spine reaches three months back, so a
  // period starting before it gets no spark rather than a short one.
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

const callRate = (rate: number | null) => (rate === null ? "—" : `${Math.round(rate * 1000) / 10}%`);

/**
 * Outreach calls answered out of those made (`outboundCalls`), the figure Reports' Calls tab prints; the
 * change is in points.
 */
export function ConnectRatePanel({
  calls,
  previous,
  aside,
  label = "Connect rate",
  seconds,
}: Cell & { calls: OutboundCalls; previous?: OutboundCalls; label?: string; seconds?: number }) {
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
  // One figure per team currency: there is no rate to fold an AED target into a USD one.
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
