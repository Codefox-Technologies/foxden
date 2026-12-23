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

/** The chart is in one currency, the table under it in every one. */
export function RevenueForecastPanel({
  forecast,
  currency,
  clock,
}: {
  forecast: ForecastMonth[];
  clock?: ReactNode;
  /** The chart currency the reader asked for, if any. */
  currency?: string;
}) {
  const { hero: heroCurrency } = chartCurrency(forecast, currency);
  // Every month of the window, zeros where it has nothing in this currency.
  const chartMonths = heroMonths(forecast, heroCurrency);
  // `forecastByMonth` fills an empty month with zeros, so `forecast` is never empty.
  const anyForecast = forecast.some((m) =>
    [m.openPipelineCentimes, m.standardForecastCentimes, m.closedWonCentimes].some(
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
                    { key: "Closed won", value: Number(m.closedWonCentimes), tone: "success" as const },
                  ],
                }))}
                legend={[
                  { key: "Open pipeline", label: "Open pipeline", tone: "neutral" },
                  { key: "Forecast", label: "Forecast", tone: "accent" },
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
