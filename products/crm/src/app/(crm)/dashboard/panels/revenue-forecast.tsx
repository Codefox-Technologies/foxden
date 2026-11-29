import type { ReactNode } from "react";
import Link from "next/link";
import { CalendarRange } from "lucide-react";
import { compactMoney, formatCentimes } from "@/common/money";
import { monthLabel } from "@codefox/shared/charts/geometry";
import type { ForecastMonth } from "@/modules/reporting/service";
import { Table, Td, Th } from "@/components/ui";
import { FluidColumns } from "@brand/react/FluidCharts";
import { EmptyState } from "@brand/react/feedback";
import { chartCurrency, heroMonths } from "../forecast";
import { Aside, Panel } from "../viz";

/**
 * Monthly forecast against what actually closed. The chart is the shape of the
 * quarter, in one currency; the table under it is the figures somebody has to
 * quote, in every currency. The AI series and column appear only while AI is on.
 */
export function RevenueForecastPanel({
  forecast,
  currency,
  ai,
  clock,
}: {
  forecast: ForecastMonth[];
  /** Which months it reads, as a chip. */
  clock?: ReactNode;
  /** The chart currency the reader asked for, if any. */
  currency?: string;
  ai: boolean;
}) {
  const { hero: heroCurrency } = chartCurrency(forecast, currency);
  // Every month of the window, zeros where it has nothing in this currency.
  const chartMonths = heroMonths(forecast, heroCurrency);
  // `forecastByMonth` always returns the full month spine, filling an empty
  // month with an all-zeros row — so `forecast` is never empty and a fresh
  // instance rendered seven rows of "0 USD" under a heading.
  const anyForecast = forecast.some((m) =>
    [m.openPipelineCentimes, m.standardForecastCentimes, m.claudeForecastCentimes, m.closedWonCentimes].some(
      (v) => v !== "0",
    ),
  );
  return (
    <Panel
      icon={CalendarRange}
      title="Revenue forecast by month"
      aside={
        <Aside>
          {clock}
          {anyForecast && heroCurrency ? <span>chart in {heroCurrency}</span> : null}
        </Aside>
      }
    >
      {!anyForecast ? (
        <EmptyState
          bare
          title="No deals with an expected close in this window"
          hint="The forecast covers three months back and three ahead. Give a deal an expected close date and it appears here."
          action={
            <Link href="/deals" className="text-sm font-medium text-accent-700 hover:text-accent-800">
              Open the deals board
            </Link>
          }
        />
      ) : (
        <>
          {chartMonths.length > 0 ? (
            <div className="mb-6">
              <FluidColumns
                label={`Revenue forecast by month, in ${heroCurrency}`}
                groups={chartMonths.map((m) => ({
                  label: monthLabel(m.month),
                  bars: [
                    { key: "Open pipeline", value: Number(m.openPipelineCentimes), tone: "neutral" as const },
                    { key: "Forecast", value: Number(m.standardForecastCentimes), tone: "accent" as const },
                    ...(ai
                      ? [{ key: "AI", value: Number(m.claudeForecastCentimes), tone: "ai" as const }]
                      : []),
                    { key: "Closed won", value: Number(m.closedWonCentimes), tone: "success" as const },
                  ],
                }))}
                legend={[
                  { key: "Open pipeline", label: "Open pipeline", tone: "neutral" },
                  { key: "Forecast", label: "Forecast", tone: "accent" },
                  // The AI's own hue, not the warning amber: nothing here is a warning.
                  ...(ai ? [{ key: "AI", label: "AI", tone: "ai" as const }] : []),
                  { key: "Closed won", label: "Closed won", tone: "success" },
                ]}
                format={(v) => compactMoney(v, heroCurrency)}
              />
            </div>
          ) : null}
          <Table className="fx-table-stack">
            <thead>
              <tr>
                <Th>Month</Th>
                <Th className="text-right">Open pipeline</Th>
                <Th className="text-right">Standard forecast</Th>
                {ai ? <Th className="text-right">AI forecast</Th> : null}
                <Th className="text-right">Closed won</Th>
              </tr>
            </thead>
            <tbody>
              {forecast.map((m) => (
                <tr key={`${m.month}-${m.currency}`}>
                  <Td className="fx-cell-primary whitespace-nowrap font-medium">
                    {m.month} <span className="text-xs text-muted-foreground">{m.currency}</span>
                  </Td>
                  <Td className="text-right tabular-nums" data-label="Open pipeline">{formatCentimes(m.openPipelineCentimes, m.currency)}</Td>
                  <Td className="text-right tabular-nums" data-label="Forecast">{formatCentimes(m.standardForecastCentimes, m.currency)}</Td>
                  {ai ? (
                    <Td className="text-right tabular-nums text-success-700" data-label="AI">{formatCentimes(m.claudeForecastCentimes, m.currency)}</Td>
                  ) : null}
                  <Td className="text-right tabular-nums" data-label="Won">{formatCentimes(m.closedWonCentimes, m.currency)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>
      )}
    </Panel>
  );
}
