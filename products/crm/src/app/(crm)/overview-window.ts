import { enumParam, textParam } from "@codefox/shared/list/params";
import { businessDateString, businessWallClock } from "@/common/business-days";
import { periodWindow } from "@/modules/reporting/aggregate";
import type { PeriodPreset } from "@/modules/reporting/report-query";
import { COUNT_MODES } from "@/modules/reporting/overview-progress";
import { previousWindow } from "@/modules/reporting/period-views";
import { businessDay, RANGES, rangeName } from "./reports/params";

/** Keeps the Overview's dates and counting between visits ("pick a range once and keep it"). */
export const OVERVIEW_PERIOD_COOKIE = "crm_overview_period";

/**
 * The Overview's period and how it counts. A link that names its dates or its
 * counting wins; otherwise `remembered` (the cookie's query string) does.
 * `query` is what every link out of the Overview carries and what the cookie
 * keeps: a valid period only, so a mistyped date is not remembered.
 * `previous` is the same working days before, as Reports compares it: this
 * month so far against as many working days of last month, a custom range
 * against as many working days just before it (`previousWindow`).
 *
 * `meetings` is the whole range for the Meetings section, which counts every
 * meeting dated in it (Bastian), the ones still to come included:
 * today, this week Monday to Monday, this month to the first of the next,
 * where `window` runs to now. The periods are every menu's (REP-14);
 * quarters and years follow `fiscalYearStartMonth`. Its `previous` is as many working days just
 * before, whole: what the meetings to sit are set against (their outcomes
 * take `previous`, up to the same point as now).
 */
export function overviewWindow(params: Record<string, string | string[] | undefined>, now: Date, remembered?: string, fiscalYearStartMonth = 1) {
  const kept = Object.fromEntries(new URLSearchParams(remembered ?? ""));
  const dates = params.range === undefined ? kept : params;
  const range = enumParam(rangeName(dates.range), RANGES) ?? "this_month";
  const mode = enumParam(params.mode ?? kept.mode, COUNT_MODES) ?? "cumulative";
  const today = businessDateString(now);
  const fromValue = textParam(dates.from) ?? `${today.slice(0, 8)}01`;
  const toValue = textParam(dates.to) ?? today;
  const from = businessDay(fromValue);
  const to = businessDay(toValue, true);
  const valid = from && to && from < to;
  const custom = range === "custom" && valid;
  const preset = range === "custom" ? "this_month" : range;
  const query: Record<string, string> = custom ? { range, from: fromValue, to: toValue, mode } : { range: preset, mode };
  const window = custom ? { from, to } : businessPresetRange(preset, now, fiscalYearStartMonth);
  const whole = custom ? window : businessPresetWhole(preset, now, fiscalYearStartMonth);
  return {
    range, fromValue, toValue, mode, window,
    previous: previousWindow(window, custom ? "custom" : preset, now),
    meetings: { window: whole, previous: previousWindow(whole, custom ? "custom" : preset, whole.to) },
    error: range === "custom" && !valid ? "Choose valid dates with the start on or before the end. Showing this month until then." : null,
    query,
  };
}

// Here, not in reports/params.ts, which the browser loads: the engine reads the database.
// A period's bounds are business-day midnights, not the server's UTC day:
// the report engine's own (`periodWindow`), so Reports, the Overview and a
// dashboard mean the same days by the same name, and the SLA and the nightly
// jobs mean them too.

/** A period's whole [from, to), in the instance's business calendar. */
export function businessPresetWhole(range: PeriodPreset, now: Date, fiscalYearStartMonth = 1): { from: Date; to: Date } {
  const days = periodWindow({ field: "createdAt", preset: range }, now, fiscalYearStartMonth)!;
  return { from: businessWallClock(days.from, "00:00"), to: businessWallClock(days.to, "00:00") };
}

/** [from, to) for a period so far: to now, or to its end once that has passed. */
export function businessPresetRange(range: PeriodPreset, now: Date, fiscalYearStartMonth = 1): { from: Date; to: Date } {
  const whole = businessPresetWhole(range, now, fiscalYearStartMonth);
  return { from: whole.from, to: whole.to < now ? whole.to : now };
}
