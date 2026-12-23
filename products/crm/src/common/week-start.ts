/**
 * The day a week starts on, in reports and calendars: `BUSINESS_WEEK_START` on the box, else the
 * instance's `business_week_start` row, Monday until somebody says. A weekday number, 0 Sunday to 6
 * Saturday. Which days are worked is `business_week`, apart. Client-safe: the browser reads `<html
 * data-week-start>`.
 */
export const FALLBACK_WEEK_START = 1;

const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** "0" to "6" or a day's name ("sun", "Sunday"); null for anything else. */
export function parseWeekStart(raw: unknown): number | null {
  const text = String(raw ?? "").trim().toLowerCase();
  if (/^[0-6]$/.test(text)) return Number(text);
  const at = text.length >= 3 ? DAY_NAMES.findIndex((name) => name.startsWith(text)) : -1;
  return at >= 0 ? at : null;
}

// One value per server process, as the zone keeps its own.
const STORED = Symbol.for("fennec.storedWeekStart");
const stored = globalThis as { [STORED]?: string };

export function rememberWeekStart(value: string | undefined): void {
  stored[STORED] = value;
}

export function weekStartDay(): number {
  if (typeof document !== "undefined") return parseWeekStart(document.documentElement.dataset.weekStart) ?? FALLBACK_WEEK_START;
  return parseWeekStart(process.env.BUSINESS_WEEK_START) ?? parseWeekStart(stored[STORED]) ?? FALLBACK_WEEK_START;
}

export function daysIntoWeek(weekday: number, start: number = weekStartDay()): number {
  return (weekday - start + 7) % 7;
}

/** The first day of the week a calendar day (YYYY-MM-DD) falls in. */
export function weekStartOf(day: string, start: number = weekStartDay()): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - daysIntoWeek(date.getUTCDay(), start));
  return date.toISOString().slice(0, 10);
}

/** From Monday: 1 to 6, then 0. */
export function weekdaysInOrder(start: number = weekStartDay()): number[] {
  return Array.from({ length: 7 }, (_, i) => (start + i) % 7);
}
