import { businessHolidays, businessHours, businessTimeZone, businessWeek } from "@/config/env";
import { addZonedDays } from "@codefox/shared/calendar/business-time.ts";
import { zoneOffsetMs } from "@codefox/shared/time/zone.ts";
import { daysIntoWeek } from "./week-start";

/**
 * The working hours, week, public holidays and time zone are the workspace's; the box's variables come
 * first.
 * The zone is not a display preference: what is derived from it is written to `tasks.due_at` and
 * `jobs.run_at`, and is the deadline `completeTask` grades an SLA against. The offset is resolved per
 * instant through `Intl`, never compiled in: a fixed one is wrong for half the year in a DST zone.
 */

/** "HH:MM" as minutes after midnight. */
function minutesOf(clock: string): number {
  return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
}

interface ZonedParts {
  year: number;
  month: number; // 0-based
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 0 = Sunday
}

/**
 * In milliseconds, positive east. NaN for an invalid instant: `formatToParts` THROWS on one, and a
 * malformed date must stay an Invalid Date the caller can test.
 */
function offsetMsAt(instant: Date, zone: string): number {
  if (Number.isNaN(instant.getTime())) return NaN;
  return zoneOffsetMs(zone, instant.getTime());
}

/** The calendar date of wall-clock fields, as YYYY-MM-DD. */
function ymd(p: ZonedParts): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${two(p.month + 1)}-${two(p.day)}`;
}

/**
 * The one test behind `isBusinessDay`, `isWithinBusinessHours` and `nextSendWindow`, which every SLA,
 * deadline and send goes through.
 */
function isClosed(p: ZonedParts): boolean {
  // Re-reads and scans BUSINESS_HOLIDAYS per check; parse it once into a Set if a list ever runs to hundreds
  // of dates.
  return !businessWeek().includes(p.weekday) || businessHolidays().includes(ymd(p));
}

function toZoned(date: Date, zone: string): ZonedParts {
  const shifted = new Date(date.getTime() + offsetMsAt(date, zone));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    weekday: shifted.getUTCDay(),
  };
}

/**
 * The instant at which the business zone reads a given wall clock.
 * Near a DST change the offset of the first pass can be from the wrong side, so both candidates are read
 * back and the one that reads as asked wins. When NEITHER does, the time does not exist and the later
 * instant is returned: `businessDayBounds` asks for 00:00, and in a zone that changes at midnight the
 * earlier one would be the day before. In the repeated hour of autumn the first is taken.
 */
function fromZoned(
  year: number,
  month: number,
  day: number,
  hour: number,
  zone: string,
  minute = 0,
): Date {
  const naive = Date.UTC(year, month, day, hour, minute);
  if (Number.isNaN(naive)) return new Date(NaN);

  const first = offsetMsAt(new Date(naive), zone);
  if (Number.isNaN(first)) return new Date(NaN);
  const early = naive - first;
  const second = offsetMsAt(new Date(early), zone);
  const late = naive - second;
  if (early === late) return new Date(early);

  // `Date.UTC` already normalised any out-of-range day, so compare against that rather than the raw
  // arguments.
  const want = new Date(naive);
  const readsBack = (instant: number): boolean => {
    const p = toZoned(new Date(instant), zone);
    return (
      p.year === want.getUTCFullYear() &&
      p.month === want.getUTCMonth() &&
      p.day === want.getUTCDate() &&
      p.hour === want.getUTCHours() &&
      p.minute === want.getUTCMinutes()
    );
  };
  if (readsBack(early)) return new Date(early);
  if (readsBack(late)) return new Date(late);
  return new Date(Math.max(early, late));
}

/** For an "HH:MM" wall clock. */
function atClock(year: number, month: number, day: number, clock: string, zone: string): Date {
  const minutes = minutesOf(clock);
  return fromZoned(year, month, day, Math.floor(minutes / 60), zone, minutes % 60);
}

// The day walks below step with `addZonedDays`, never `+ N * 24h`: a calendar day is 23 or 25 hours across
// a DST change, and these walks produce stored deadlines.

export function isBusinessDay(date: Date, zone: string = businessTimeZone()): boolean {
  return !isClosed(toZoned(date, zone));
}

/** From their start, up to but not including their end. */
export function isWithinBusinessHours(date: Date, zone: string = businessTimeZone()): boolean {
  const p = toZoned(date, zone);
  if (isClosed(p)) return false;
  const { start, end } = businessHours();
  const now = p.hour * 60 + p.minute;
  return now >= minutesOf(start) && now < minutesOf(end);
}

/**
 * Close of the NEXT business day, or of the `days`th one after it arrived
 * (`first_response_business_days`). A lead arriving Friday night or Saturday is due at Monday's close, or
 * Tuesday's when Monday is a public holiday.
 */
export function firstResponseDueAt(receivedAt: Date, zone: string = businessTimeZone(), days = 1): Date {
  const p = toZoned(receivedAt, zone);
  let candidate = atClock(p.year, p.month, p.day, businessHours().end, zone);
  for (let left = days; left > 0; left--) {
    do {
      candidate = addZonedDays(candidate, 1, zone);
    } while (!isBusinessDay(candidate, zone));
  }
  return candidate;
}

/**
 * Today's end of hours when `now` is on a business day and not yet past it, else the next business day's.
 * The same-day deadline; `firstResponseDueAt` is the next-day one.
 */
export function closeOfBusiness(now: Date, zone: string = businessTimeZone()): Date {
  const p = toZoned(now, zone);
  let close = atClock(p.year, p.month, p.day, businessHours().end, zone);
  if (isBusinessDay(now, zone) && now.getTime() <= close.getTime()) return close;
  do {
    close = addZonedDays(close, 1, zone);
  } while (!isBusinessDay(close, zone));
  return close;
}

/**
 * Not `addBusinessDays`, which keeps the clock time it was given: a task raised at 22:00 would fall due at
 * 22:00. Zero or fewer days is today's close, or the next business day's once today's has passed.
 */
export function closeOfBusinessIn(days: number, now: Date = new Date(), zone: string = businessTimeZone()): Date {
  if (days <= 0) return closeOfBusiness(now, zone);
  return businessWallClock(businessDateString(addBusinessDays(now, days, zone), zone), businessHours().end, zone);
}

/**
 * "HH:MM" on the business clock: an hour before the working day starts. Clamped at 00:00, since an hour
 * before a 00:30 start is yesterday, outside the digest's own date.
 */
export function morningDigestClock(): string {
  const minutes = Math.max(0, minutesOf(businessHours().start) - 60);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}

/** Skips days off and holidays, preserving time of day. */
export function addBusinessDays(date: Date, days: number, zone: string = businessTimeZone()): Date {
  let result = new Date(date.getTime());
  let remaining = days;
  while (remaining > 0) {
    result = addZonedDays(result, 1, zone);
    if (isBusinessDay(result, zone)) remaining -= 1;
  }
  return result;
}

/** The business zone's calendar date (YYYY-MM-DD) for an instant. */
export function businessDateString(
  date: Date = new Date(),
  zone: string = businessTimeZone(),
): string {
  return ymd(toZoned(date, zone));
}

/**
 * "2026-10-05T00:31:16+01:00": ISO 8601 on the business clock with its offset, not `toISOString()`, so an
 * export shows the day the screens show. To the second: the formatter has no milliseconds.
 */
export function businessIsoString(at: Date, zone: string = businessTimeZone()): string {
  const offset = offsetMsAt(at, zone);
  const wall = new Date(Math.floor(at.getTime() / 1000) * 1000 + offset).toISOString().slice(0, 19);
  const minutes = Math.abs(offset) / 60_000;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${wall}${offset < 0 ? "-" : "+"}${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}

/** YYYY-MM, `offset` months away. The business calendar's month, never read off the UTC clock. */
export function businessMonth(
  date: Date = new Date(),
  offset = 0,
  zone: string = businessTimeZone(),
): string {
  const p = toZoned(date, zone);
  // Date.UTC carries a month past either end of the year into the next one.
  const first = new Date(Date.UTC(p.year, p.month + offset, 1));
  return `${first.getUTCFullYear()}-${String(first.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * 00:00 on the first day of the business week containing `date`, as an instant. The business zone's week,
 * not the container's, starting on the team's first day (`business_week_start`).
 */
export function businessWeekStart(date: Date = new Date(), zone: string = businessTimeZone()): Date {
  const p = toZoned(date, zone);
  return fromZoned(p.year, p.month, p.day - daysIntoWeek(p.weekday), 0, zone);
}

/**
 * Midnight on the business clock: where every "last N days" report window starts, so they all count the
 * same days. Calendar arithmetic, so a daylight-saving change cannot move it an hour.
 */
export function businessDaysAgo(days: number, now: Date = new Date(), zone: string = businessTimeZone()): Date {
  const p = toZoned(now, zone);
  return fromZoned(p.year, p.month, p.day - days, 0, zone);
}

/** UTC bounds for the business zone's calendar day containing `date`. */
export function businessDayBounds(
  date: Date,
  zone: string = businessTimeZone(),
): { start: Date; end: Date } {
  const p = toZoned(date, zone);
  const start = fromZoned(p.year, p.month, p.day, 0, zone);
  const end = fromZoned(p.year, p.month, p.day + 1, 0, zone);
  return { start, end };
}

/** The single way to turn a business date and time into an instant. */
export function businessWallClock(
  dateStr: string,
  time: string,
  zone: string = businessTimeZone(),
): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  // `??` is not enough: an empty date part splits to [""] and `Number("")` is 0, which would give 1 January
  // 1900 instead of an Invalid Date the caller can refuse.
  if (![y, m, d, hh, mm].every((n) => Number.isFinite(n))) return new Date(NaN);
  return fromZoned(y as number, (m as number) - 1, d as number, hh as number, zone, mm as number);
}

/**
 * With an offset it is exactly that instant; without one it is business wall-clock time. A bare date is
 * that business day, and `bound` picks its first instant ("start"), its last ("end") or its close of
 * business ("close"). Never `new Date(s)`, which reads the container's UTC. Undefined when it is none of
 * these.
 */
export function parseBusinessInstant(
  input: string,
  bound: "start" | "end" | "close",
  zone: string = businessTimeZone(),
): Date | undefined {
  const text = input.trim();
  // A date that does not exist ("2026-02-30") would roll over into a real one rather than fail.
  const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (!day) return undefined;
  const [y, m, d] = day.slice(1).map(Number) as [number, number, number];
  const calendar = new Date(Date.UTC(y, m - 1, d));
  if (calendar.getUTCMonth() !== m - 1 || calendar.getUTCDate() !== d) return undefined;
  if (/(?:z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const at = new Date(text);
    return Number.isNaN(at.getTime()) ? undefined : at;
  }
  const parts = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?)?$/.exec(text);
  if (!parts) return undefined;
  const [, date, time] = parts as unknown as [string, string, string | undefined];
  if (time) {
    const [hh, mm] = time.split(":").map(Number) as [number, number];
    if (hh > 23 || mm > 59) return undefined;
  }
  let at: Date;
  if (time) at = businessWallClock(date, time, zone);
  else if (bound === "close") at = businessWallClock(date, businessHours().end, zone);
  else {
    const start = businessWallClock(date, "00:00", zone);
    at = bound === "start" ? start : new Date(businessDayBounds(start, zone).end.getTime() - 1);
  }
  return Number.isNaN(at.getTime()) ? undefined : at;
}

/**
 * A bare date says the day, not the moment: today is now, an earlier day its LAST instant, so the calls
 * that booked the meeting come before the booking. A later date is left for the caller to refuse.
 */
export function agreedAt(input: string, now: Date = new Date(), zone: string = businessTimeZone()): Date | undefined {
  const text = input.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text) && text === businessDateString(now, zone)) return now;
  return parseBusinessInstant(text, "end", zone);
}

/** The earliest instant at or after `date` inside the working hours of a working day. */
export function nextSendWindow(date: Date, zone: string = businessTimeZone()): Date {
  if (isWithinBusinessHours(date, zone)) return date;
  const p = toZoned(date, zone);
  const { start } = businessHours();
  let candidate: Date;
  if (!isClosed(p) && p.hour * 60 + p.minute < minutesOf(start)) {
    candidate = atClock(p.year, p.month, p.day, start, zone);
  } else {
    // Past today's window (or a closed day): the opening the next day, then skip closed days.
    candidate = atClock(p.year, p.month, p.day + 1, start, zone);
  }
  while (!isBusinessDay(candidate, zone)) {
    candidate = addZonedDays(candidate, 1, zone);
  }
  return candidate;
}

/** A YYYY-MM-DD date, holidays aside: what a day-by-day chart shades as a day off. */
export function inBusinessWeek(date: string): boolean {
  return businessWeek().includes(new Date(`${date}T00:00:00Z`).getUTCDay());
}

/** A day of the week, not a public holiday: what the reports set a period against and average over. */
export function isWorkingDate(date: string, zone: string = businessTimeZone()): boolean {
  return isBusinessDay(businessWallClock(date, "12:00", zone), zone);
}

/** Every business date from `from` up to the day `to` (or `now`, if sooner) falls on, at most 400. */
export function datesIn(window: { from: Date; to: Date }, now: Date, zone: string = businessTimeZone()): string[] {
  const last = businessDateString(new Date(Math.min(window.to.getTime(), now.getTime()) - 1), zone);
  const out: string[] = [];
  for (let day = businessDateString(window.from, zone); day <= last && out.length < 400; ) {
    out.push(day);
    const next = new Date(`${day}T12:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    day = next.toISOString().slice(0, 10);
  }
  return out;
}
