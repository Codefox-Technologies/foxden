import { eventsOnDay, type CalendarInterval } from "@/packages/brand/react/calendar-layout";

/** YYYY-MM-DD on a wall clock, with no zone. Client-safe. */
export type CalendarView = "month" | "week" | "day";
export const CALENDAR_VIEWS: readonly CalendarView[] = ["month", "week", "day"];

const DAY_MS = 86_400_000;
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

const toUtc = (day: string): number => {
  const m = YMD.exec(day)!;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
};
const fromUtc = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export function isDay(day: unknown): day is string {
  return typeof day === "string" && YMD.test(day) && fromUtc(toUtc(day)) === day;
}

export const addDays = (day: string, n: number): string => fromUtc(toUtc(day) + n * DAY_MS);

export function mondayOf(day: string): string {
  const dow = new Date(toUtc(day)).getUTCDay() || 7;
  return addDays(day, 1 - dow);
}

export function addMonths(day: string, n: number): string {
  const d = new Date(toUtc(day));
  return fromUtc(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
}

export function periodDays(view: CalendarView, day: string): { first: string; last: string } {
  if (view === "day") return { first: day, last: day };
  if (view === "week") {
    const first = mondayOf(day);
    return { first, last: addDays(first, 6) };
  }
  const start = `${day.slice(0, 7)}-01`;
  const next = addMonths(start, 1);
  return { first: mondayOf(start), last: addDays(mondayOf(addDays(next, 6)), -1) };
}

/** A month's own days: its grid's days of the months either side are drawn, not counted. */
export function countedDays(view: CalendarView, day: string): string[] {
  if (view === "day") return [day];
  if (view === "week") return Array.from({ length: 7 }, (_, i) => addDays(mondayOf(day), i));
  const first = `${day.slice(0, 7)}-01`;
  const days: string[] = [];
  for (let d = first; d.slice(0, 7) === first.slice(0, 7); d = addDays(d, 1)) days.push(d);
  return days;
}

/** Widened by a day either side, so a viewer's zone never drops an item at the edge. */
export function periodInstants(view: CalendarView, day: string): { from: Date; to: Date } {
  const { first, last } = periodDays(view, day);
  return { from: new Date(toUtc(first) - DAY_MS), to: new Date(toUtc(last) + 2 * DAY_MS) };
}

export function stepDay(view: CalendarView, day: string, by: 1 | -1): string {
  if (view === "day") return addDays(day, by);
  if (view === "week") return addDays(mondayOf(day), 7 * by);
  return addMonths(day, by);
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function periodTitle(view: CalendarView, day: string): string {
  const d = new Date(toUtc(view === "week" ? mondayOf(day) : day));
  if (view === "month") return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  const dm = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  return view === "week" ? `Week of ${dm}` : `${WEEKDAYS[d.getUTCDay()]} ${dm}`;
}

export function periodWords(view: CalendarView, day: string): string {
  const title = periodTitle(view, day);
  return view === "month" ? `in ${title.split(" ")[0]}` : view === "week" ? `in the week of ${title.slice(8)}` : `on ${title}`;
}

export function onDayAt(z: { year: number; month: number; day: number; hour: number; minute: number }): string {
  const weekday = WEEKDAYS[new Date(Date.UTC(z.year, z.month - 1, z.day)).getUTCDay()];
  return `${weekday} ${z.day} ${MONTHS[z.month - 1]}, ${String(z.hour).padStart(2, "0")}:${String(z.minute).padStart(2, "0")}`;
}

/**
 * In the viewer's zone: the read is a day wider either side, so its length is not the count. A stretch that crosses
 * midnight is counted once.
 */
export function countOnDays(items: readonly CalendarInterval[], view: CalendarView, day: string, zone: string): number {
  const on = new Set<string>();
  for (const d of countedDays(view, day)) for (const item of eventsOnDay(items, d, zone).timed) on.add(item.id);
  return on.size;
}
