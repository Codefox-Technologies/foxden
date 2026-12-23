/**
 * Client-safe and pure: every screen and job reads the week start and working hours through this, so they
 * agree.
 */

import { DEFAULT_WEEK_START, weekStartDay, type WeekStart } from "@/lib/calendar-week";
export * from "@/lib/calendar-week";

const DAY_MS = 86_400_000;
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** YYYY-MM-DD. */
export function startOfWeek(day: string, weekStart: WeekStart = DEFAULT_WEEK_START): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, -((dow - weekStartDay(weekStart) + 7) % 7));
}

/** A business calendar's week: index 0 Sunday, each day's working intervals in minutes from midnight. */
export type WorkingWeek = ReadonlyArray<ReadonlyArray<{ start: number; end: number }>>;

/** The visible day of a time grid, in whole hours (`end` exclusive), and where it scrolls to first. */
export interface DayWindow { start: number; end: number; scroll: number }

/** 06:00 to 21:00, at 08:00. */
export const CALENDAR_DAY: DayWindow = { start: 6, end: 21, scroll: 8 };
export const DISPATCH_DAY: DayWindow = { start: 6, end: 20, scroll: 6 };

function span(week: WorkingWeek | null | undefined): { first: number; last: number } | null {
  const all = (week ?? []).flat();
  if (!all.length) return null;
  return { first: Math.min(...all.map((i) => i.start)), last: Math.max(...all.map((i) => i.end)) };
}

/**
 * An hour of room either side of the working day, widened to `base` so a job booked early or late is never
 * cut off, and scrolled to an hour before work starts. With no working hours, `base` itself.
 */
export function dayWindow(week: WorkingWeek | null | undefined, base: DayWindow): DayWindow {
  const s = span(week);
  if (!s) return base;
  const start = Math.max(0, Math.min(base.start, Math.floor(s.first / 60) - 1));
  const end = Math.min(24, Math.max(base.end, Math.ceil(s.last / 60) + 1));
  return { start, end, scroll: Math.max(start, Math.min(end - 1, Math.floor(s.first / 60) - 1)) };
}

/** 24 is the day's end. */
export const hourTime = (h: number): string => `${String(h).padStart(2, "0")}:00:00`;

/** Hours per weekday, Monday first (lib/core/capacity's WeekHours order). */
export type MondayFirstHours = [number, number, number, number, number, number, number];
/** A person's working hours when nobody set theirs, and the workspace has no working hours: 8 h Monday to Friday. */
export const DEFAULT_CAPACITY: MondayFirstHours = [8, 8, 8, 8, 8, 0, 0];

/** To the hundredth of an hour. */
export function capacityFromHours(week: WorkingWeek | null | undefined): MondayFirstHours {
  if (!span(week)) return [...DEFAULT_CAPACITY];
  const hours = (d: number) => Math.round(((week![d] ?? []).reduce((n, i) => n + (i.end - i.start), 0) / 60) * 100) / 100;
  return [1, 2, 3, 4, 5, 6, 0].map(hours) as MondayFirstHours;
}

export interface ClientClock { timezone: string; weekStart: WeekStart; currency: string; hours: WorkingWeek | null }
export const DEFAULT_CLOCK: ClientClock = { timezone: "Europe/London", weekStart: DEFAULT_WEEK_START, currency: "GBP", hours: null };
