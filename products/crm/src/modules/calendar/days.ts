/**
 * The calendar view of a list (Corwin, Twenty has one beside its table
 * and kanban): the pure half, client-safe. Days are business dates written
 * YYYY-MM-DD, so the arithmetic is on the calendar alone, at UTC noon, and no
 * clock or zone of the machine running it can move a record to the next day.
 * `service.ts` turns a record's value into its day on the business clock.
 */

import { addDays, addMonths as addMonthsOf } from "@/common/date-math";
import { weekStartDay, weekStartOf } from "@/common/week-start";

// Re-exported so the calendar components keep one import for their day maths.
export { addDays };

export type CalendarMode = "month" | "week";

/** The URL's calendar params, which every filter bar on a list carries. */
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

/** Seven days from the first of `day`'s week. */
export function weekOf(day: string, start: number = weekStartDay()): string[] {
  const first = firstOfWeek(day, start);
  return Array.from({ length: 7 }, (_, i) => addDays(first, i));
}

/** The weeks a month's grid draws, from the week's first day: whole weeks from the one holding the 1st to the one holding the last day. */
export function monthWeeks(month: string, start: number = weekStartDay()): string[][] {
  const first = `${month}-01`;
  const last = addDays(`${addMonths(month, 1)}-01`, -1);
  const weeks: string[][] = [];
  for (let day = firstOfWeek(first, start); day <= last; day = addDays(day, 7)) weeks.push(weekOf(day, start));
  return weeks;
}

/** A month (YYYY-MM), `n` months on. */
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

/**
 * What the address asks the calendar to show: a `week` (any day of it) is
 * that week, else a `month` (YYYY-MM), else the month holding `today`.
 * Anything malformed is today's, as an unknown view is the table.
 */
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

/** "October 2026", for the month view's heading. */
export function monthTitle(month: string): string {
  return new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(at(`${month}-01`));
}
