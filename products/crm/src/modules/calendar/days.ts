/**
 * Client-safe. Days are business dates (YYYY-MM-DD) and the arithmetic is at UTC noon, so no clock or zone
 * of the machine can move a record to the next day.
 */

import { addDays, addMonths as addMonthsOf } from "@/common/date-math";
import { weekStartDay, weekStartOf } from "@/common/week-start";

export { addDays };

type CalendarMode = "month" | "week";

export const CALENDAR_PARAMS = ["date", "month", "week"] as const;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH = /^(\d{4})-(\d{2})$/;

const at = (day: string) => new Date(`${day}T12:00:00Z`);
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** A real calendar day, YYYY-MM-DD (not 2026-02-31). */
export function isDay(value: unknown): value is string {
  if (typeof value !== "string" || !DAY.test(value)) return false;
  const d = at(value);
  return !Number.isNaN(d.getTime()) && ymd(d) === value;
}

/** The first day of `day`'s week: the team's (`business_week_start`, Monday until somebody says). */
export function firstOfWeek(day: string, start: number = weekStartDay()): string {
  return weekStartOf(day, start);
}

function weekOf(day: string, start: number = weekStartDay()): string[] {
  const first = firstOfWeek(day, start);
  return Array.from({ length: 7 }, (_, i) => addDays(first, i));
}

/** Whole weeks from the one holding the 1st to the one holding the last day. */
function monthWeeks(month: string, start: number = weekStartDay()): string[][] {
  const first = `${month}-01`;
  const last = addDays(`${addMonths(month, 1)}-01`, -1);
  const weeks: string[][] = [];
  for (let day = firstOfWeek(first, start); day <= last; day = addDays(day, 7)) weeks.push(weekOf(day, start));
  return weeks;
}

export function addMonths(month: string, n: number): string {
  return addMonthsOf(`${month}-01`, n).slice(0, 7);
}

export interface CalendarRange {
  mode: CalendarMode;
  /** The month on screen (YYYY-MM): the grid's, or the one a week view's first day is in. */
  month: string;
  /** The week view's first day; null on a month. */
  week: string | null;
  /** The grid, a row of seven days each. */
  weeks: string[][];
  /** The first and last day drawn, both included. */
  from: string;
  to: string;
}

/** A `week` wins over a `month`. Anything malformed is today's month. */
export function calendarRange(params: { month?: unknown; week?: unknown }, today: string): CalendarRange {
  if (isDay(params.week)) {
    const days = weekOf(params.week);
    return { mode: "week", month: days[0]!.slice(0, 7), week: days[0]!, weeks: [days], from: days[0]!, to: days[6]! };
  }
  const month = typeof params.month === "string" && MONTH.test(params.month) && isDay(`${params.month}-01`) ? params.month : today.slice(0, 7);
  const weeks = monthWeeks(month);
  return { mode: "month", month, week: null, weeks, from: weeks[0]![0]!, to: weeks.at(-1)![6]! };
}

/** A day as every Fennec screen writes one: DD/MM/YYYY. */
export function formatDay(day: string): string {
  const [y, m, d] = day.split("-");
  return `${d}/${m}/${y}`;
}

export function monthTitle(month: string): string {
  return new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(at(`${month}-01`));
}
