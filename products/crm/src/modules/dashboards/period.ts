import { addDays, addMonths } from "@/common/date-math";
import { periodWindow } from "@/modules/reporting/aggregate";
import type { ReportQueryInput } from "@/modules/reporting/report-query";
import { DEFAULT_RANGE, type DashboardFilters, type DashboardRange } from "./spec";

/** Business days held as YYYY-MM-DD, `to` being the first day after. */
export interface Window {
  from: string;
  to: string;
}

/**
 * A dashboard's period as business days, from its range (this month unless it
 * says otherwise). Every bound is a midnight on the business clock and
 * quarters follow the financial year: the report engine's own `periodWindow`,
 * so a widget and the engine can never disagree about what "last month" is.
 */
export function dashboardWindow(filters: DashboardFilters, now: Date, fiscalYearStartMonth: number): Window {
  const range = filters.range ?? DEFAULT_RANGE;
  if (range === "custom" && filters.from && filters.to) return { from: filters.from, to: addDays(filters.to, 1) };
  // A custom range missing a day falls back to the default rather than to all time.
  const preset: Exclude<DashboardRange, "custom"> = range === "custom" ? "this_month" : range;
  return periodWindow({ field: "createdAt", preset }, now, fiscalYearStartMonth)!;
}

/**
 * The period before `window`, of the same kind: the month before a month, the
 * quarter before a quarter, otherwise as many days just before it.
 */
export function previousWindow(window: Window): Window {
  const firstOfMonth = (day: string) => day.endsWith("-01");
  if (firstOfMonth(window.from) && firstOfMonth(window.to)) {
    const [fy, fm] = window.from.split("-").map(Number) as [number, number];
    const [ty, tm] = window.to.split("-").map(Number) as [number, number];
    return { from: addMonths(window.from, -((ty - fy) * 12 + (tm - fm))), to: window.from };
  }
  const days = Math.round((Date.parse(window.to) - Date.parse(window.from)) / 86_400_000);
  return { from: addDays(window.from, -days), to: window.from };
}

/** A window as a report query's dateRange on `field`, both days counted. */
export function windowRange(field: string, window: Window): NonNullable<ReportQueryInput["dateRange"]> {
  return { field, from: window.from, to: addDays(window.to, -1) };
}

/** How many days a window spans: what the panels that count back from today are given. */
export function windowDays(window: Window): number {
  return Math.round((Date.parse(window.to) - Date.parse(window.from)) / 86_400_000);
}
