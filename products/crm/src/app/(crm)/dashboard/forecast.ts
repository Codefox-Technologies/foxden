import type { ForecastMonth } from "@/modules/reporting/service";

/**
 * The one currency the forecast chart is in, and every one the reader could pick. Never two in one chart.
 * The default is the currency with the most money across the window, not whichever sorts first.
 */
export function chartCurrency(
  forecast: readonly ForecastMonth[],
  requested?: string | null,
): { hero: string | null; currencies: string[] } {
  const currencyWeight = new Map<string, number>();
  for (const m of forecast) {
    currencyWeight.set(
      m.currency,
      (currencyWeight.get(m.currency) ?? 0) +
        Number(m.openPipelineCentimes) +
        Number(m.closedWonCentimes),
    );
  }
  return {
    currencies: [...currencyWeight.keys()].sort(),
    hero:
      requested && currencyWeight.has(requested)
        ? requested
        : ([...currencyWeight.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null),
  };
}

/**
 * Every month of the window, in one currency, zeros included: `forecastByMonth` returns a row per (month,
 * currency), so filtering alone would skip months. The rows themselves stay raw, since forecast_by_month
 * and the snapshots read them.
 */
export function heroMonths(forecast: readonly ForecastMonth[], currency: string | null): ForecastMonth[] {
  if (!currency) return [];
  return [...new Set(forecast.map((r) => r.month))].map(
    (month) =>
      forecast.find((r) => r.month === month && r.currency === currency) ?? {
        month,
        currency,
        openPipelineCentimes: "0",
        standardForecastCentimes: "0",
        claudeForecastCentimes: "0",
        closedWonCentimes: "0",
      },
  );
}
