import type { ForecastMonth } from "@/modules/reporting/service";

/**
 * The one currency the forecast chart, and the Closed revenue spark drawn from
 * it, are in, and every currency the reader could pick instead. Shared by the
 * two panels and the filter bar, so the facet always names the chart's currency.
 *
 * One currency in the chart: three months of ZAR beside three of USD is a bar
 * length that means nothing. Which one was `forecast[0].currency` — whichever
 * sorted first inside the earliest month — so a workspace that bills in USD
 * and takes one AED deal charted AED and labelled itself correctly while
 * being the wrong chart. The default is now the currency carrying the most
 * money across the window, and the reader can say otherwise.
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
 * The forecast chart's series: every month of the window, in one currency. Its
 * own module so it is testable without rendering the page, the same reason as
 * targets.ts.
 *
 * `forecastByMonth` returns one row per (month, currency), and gives a month
 * with no deals at all one zero row in the default currency. Filtered to the
 * chart's currency, a month whose only deals were in another one had no row,
 * so the axis ran Nov 26, Jan 27 above a table that listed December. Every
 * month of the window has a row in `forecast`, so its months are the spine,
 * and a month with nothing in `currency` is drawn as zeros: a time axis that
 * skips its quiet months lies about its own spacing. The rows are left as they
 * are, since forecast_by_month and the snapshots read them raw.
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
