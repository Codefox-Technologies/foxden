/**
 * The day a week starts on, in reports and calendars (Corwin, C2: a
 * Sunday to Thursday team counts its week from Sunday): `BUSINESS_WEEK_START`
 * on the box, else the instance's `business_week_start` row, set on Settings,
 * Business clock or with set_setting. A weekday number, 0 Sunday … 6
 * Saturday. Monday until somebody says, which is every instance's week before
 * it was a setting. Which days are worked is `business_week`, apart.
 *
 * Client-safe and pure: the browser reads `<html data-week-start>`, which the
 * root layout stamps, as `displayTimeZone()` reads `data-tz`.
 */
export const FALLBACK_WEEK_START = 1;

const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** "0" … "6" or a day's name ("sun", "Sunday"); null for anything else. */
export function parseWeekStart(raw: unknown): number | null {
  const text = String(raw ?? "").trim().toLowerCase();
  if (/^[0-6]$/.test(text)) return Number(text);
  const at = text.length >= 3 ? DAY_NAMES.findIndex((name) => name.startsWith(text)) : -1;
  return at >= 0 ? at : null;
}

// ponytail: one value per server process, as the zone and the business calendar keep theirs.
const STORED = Symbol.for("fennec.storedWeekStart");
const stored = globalThis as { [STORED]?: string };

/** Remember the instance's row, as the last settings read found it (`getSettings` and `setClock` call it). */
export function rememberWeekStart(value: string | undefined): void {
  stored[STORED] = value;
}

/** The weekday a week starts on. */
export function weekStartDay(): number {
  if (typeof document !== "undefined") return parseWeekStart(document.documentElement.dataset.weekStart) ?? FALLBACK_WEEK_START;
  return parseWeekStart(process.env.BUSINESS_WEEK_START) ?? parseWeekStart(stored[STORED]) ?? FALLBACK_WEEK_START;
}

/** How many days into its week a weekday is. */
export function daysIntoWeek(weekday: number, start: number = weekStartDay()): number {
  return (weekday - start + 7) % 7;
}

/** The first day of the week a calendar day (YYYY-MM-DD) falls in. */
export function weekStartOf(day: string, start: number = weekStartDay()): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - daysIntoWeek(date.getUTCDay(), start));
  return date.toISOString().slice(0, 10);
}

/** The seven weekday numbers in the week's order: 1…6, 0 from Monday. */
export function weekdaysInOrder(start: number = weekStartDay()): number[] {
  return Array.from({ length: 7 }, (_, i) => (start + i) % 7);
}
