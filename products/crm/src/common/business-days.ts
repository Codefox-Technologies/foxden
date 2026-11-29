import { businessHolidays, businessHours, businessTimeZone, businessWeek } from "@/config/env";
import { daysIntoWeek } from "./week-start";

/**
 * Business-day arithmetic for the "reply within one business day" SLA, the
 * sequence send-windows, the same-day deadlines, and the calendar day the
 * nightly jobs bucket by.
 *
 * The **working hours** are configurable (`business_hours`, else
 * `BUSINESS_HOURS`, default `09:00-18:00`, to the minute, on the business
 * zone's clock). They were
 * compiled-in constants until an instance's day turned out to run to 20:00,
 * and a constant is right for one client at a time.
 *
 * The **work week** is the workspace's (`business_week`, else `BUSINESS_WEEK`,
 * Monday to Friday by default; Corwin, Decision 8: a Sunday to Thursday
 * team is a real customer, so the week stopped being fixed). A day off the
 * week is closed. **Public holidays** are dates, not a week (`business_holidays`,
 * else `BUSINESS_HOLIDAYS`): `isClosed` treats each like a day off, and every
 * helper below asks it. The week still STARTS on Monday in reports and
 * calendars (`businessWeekStart`), whatever days it works.
 *
 * The **timezone** is configurable (`BUSINESS_TIMEZONE`, else the instance's
 * own, UTC until an admin picks one), and it has to be, because it is not a display preference: the
 * value derived from it is written to `tasks.due_at`, to
 * `sequence_enrollments.next_run_at`, to `jobs.run_at` and its idempotency key,
 * and it is the deadline `completeTask` grades an SLA against. Two hours out
 * means a reply that arrived at 17:00 local is recorded as a breach.
 *
 * This module used to hold `DUBAI_OFFSET_MS = 4h` and argued, correctly, that a
 * fixed offset is exact for a zone with no DST. The argument stops holding the
 * moment the zone is somebody else's — an instance in London with a compiled
 * `+01:00` would be an hour wrong for five months of the year, which is a worse
 * failure than the one being fixed because it is seasonal. So the offset is
 * resolved per instant through `Intl`, which is a built-in rather than a
 * dependency, and the module stays deterministic given a zone.
 */

/** "HH:MM" as minutes after midnight. */
function minutesOf(clock: string): number {
  return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
}

/** `Intl.DateTimeFormat` is expensive to construct and these are immutable. */
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(zone, f);
  }
  return f;
}

interface ZonedParts {
  year: number;
  month: number; // 0-based
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 0 = Sunday
}

/** The zone's UTC offset at a given instant, in milliseconds. Positive east.
 *  NaN for an invalid instant — `formatToParts` THROWS on one, and a malformed
 *  date must propagate as an Invalid Date the caller can test, not as an
 *  exception that takes out a server action's error handling. */
function offsetMsAt(instant: Date, zone: string): number {
  if (Number.isNaN(instant.getTime())) return NaN;
  const parts = formatterFor(zone).formatToParts(instant);
  const get = (type: string): number => {
    const found = parts.find((p) => p.type === type);
    return found ? Number(found.value) : 0;
  };
  const asIfUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  // Compare whole seconds: the formatter has no milliseconds to give back.
  return asIfUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** The calendar date of wall-clock fields, as YYYY-MM-DD. */
function ymd(p: ZonedParts): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${two(p.month + 1)}-${two(p.day)}`;
}

/**
 * A day the business does not work: the weekend, or a public holiday on the
 * business calendar. The one test behind `isBusinessDay`,
 * `isWithinBusinessHours` and `nextSendWindow`, which every SLA, deadline,
 * send and working-hours pop-up goes through.
 */
function isClosed(p: ZonedParts): boolean {
  // ponytail: re-reads and scans BUSINESS_HOLIDAYS per check; parse it once
  // into a Set if a list ever runs to hundreds of dates.
  return !businessWeek().includes(p.weekday) || businessHolidays().includes(ymd(p));
}

/** Wall-clock fields in the business zone. */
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
 *
 * Two passes, then a read-back. The first offset is the one that applies at the
 * naive UTC instant, which can be from the wrong side of a transition; the
 * second is read at the corrected instant. Away from a transition they agree
 * and the answer is exact.
 *
 * Near one they do not, and which of the two candidates is right depends on
 * which side of the change the transition falls — for a 01:00 UK spring-forward
 * it is the later candidate, for a midnight one (Santiago, Beirut) it is the
 * earlier. Rather than reason about that per zone, both candidates are read
 * back: whichever actually reads as the wall clock asked for is the answer.
 *
 * When NEITHER does, the time genuinely does not exist — the hour a
 * spring-forward skips — and the later instant is returned, which is the first
 * moment after the gap. That is the same "shift forward" convention Temporal
 * and java.time use, and it matters here: `businessDayBounds` asks for 00:00,
 * and in a zone whose change is at midnight the backward answer would be 23:00
 * on the day before, putting the start of a day outside that day.
 *
 * In the repeated hour of an autumn fall-back both candidates read back
 * correctly; either is defensible and the first is taken.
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

  // `Date.UTC` already normalised any out-of-range day, so compare against what
  // was actually asked for rather than the raw arguments.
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

/** `fromZoned` for an "HH:MM" wall clock — the shape the working hours come in. */
function atClock(year: number, month: number, day: number, clock: string, zone: string): Date {
  const minutes = minutesOf(clock);
  return fromZoned(year, month, day, Math.floor(minutes / 60), zone, minutes % 60);
}

/**
 * The same wall clock, N calendar days later in the business zone.
 *
 * Not `+ N * 24h`. A calendar day is 23 or 25 hours across a DST change, so
 * adding a fixed 86 400 000 ms moves the wall clock by an hour — and these
 * walks produce `tasks.due_at`, `sequence_enrollments.next_run_at` and the SLA
 * deadline that `completeTask` grades against, so an hour of drift is a stored
 * wrong answer rather than a cosmetic one. Re-resolving through `fromZoned`
 * keeps 18:00 local at 18:00 local.
 */
function addZonedDays(date: Date, days: number, zone: string): Date {
  const p = toZoned(date, zone);
  return fromZoned(p.year, p.month, p.day + days, p.hour, zone, p.minute);
}

export function isBusinessDay(date: Date, zone: string = businessTimeZone()): boolean {
  return !isClosed(toZoned(date, zone));
}

/** Inside the working hours: from their start, up to but not including their end. */
export function isWithinBusinessHours(date: Date, zone: string = businessTimeZone()): boolean {
  const p = toZoned(date, zone);
  if (isClosed(p)) return false;
  const { start, end } = businessHours();
  const now = p.hour * 60 + p.minute;
  return now >= minutesOf(start) && now < minutesOf(end);
}

/**
 * SLA due date for an inbound lead: close of the NEXT business day (the end of
 * the working hours, local), or of the `days`th business day after it arrived
 * (the team's `first_response_business_days`, PROC-03). A lead arriving Friday
 * night or Saturday is due at Monday's close, or Tuesday's when Monday is a
 * public holiday. The other next-day deadlines (a kickoff, a proposal) keep
 * one day.
 */
export function firstResponseDueAt(receivedAt: Date, zone: string = businessTimeZone(), days = 1): Date {
  const p = toZoned(receivedAt, zone);
  let candidate = atClock(p.year, p.month, p.day, businessHours().end, zone);
  // Advance at least one CALENDAR day per business day, skipping the weekend and holidays.
  for (let left = days; left > 0; left--) {
    do {
      candidate = addZonedDays(candidate, 1, zone);
    } while (!isBusinessDay(candidate, zone));
  }
  return candidate;
}

/**
 * Close of the business day `now` belongs to: today's end of hours when `now`
 * is on a business day and not yet past it, else the next business day's.
 *
 * The same-day deadline — a missed call, a paper that is ready — where
 * `firstResponseDueAt` is the next-day one. The missed-call rescue and the
 * paper staging each wrote "18:00" by hand beside the old constant, so the
 * day's end lived in three places and changing the constant moved one.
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
 * Close of business on the day `days` business days after `now`: when a task
 * the system raises falls due. `addBusinessDays` keeps the clock time it was
 * given, so a rebook raised by the 22:00 calendar sync fell due at 22:00 the
 * next day and its reminders rang after everybody had gone home. Zero or fewer
 * days is today's close, or the next business day's once today's has passed.
 */
export function closeOfBusinessIn(days: number, now: Date = new Date(), zone: string = businessTimeZone()): Date {
  if (days <= 0) return closeOfBusiness(now, zone);
  return businessWallClock(businessDateString(addBusinessDays(now, days, zone), zone), businessHours().end, zone);
}

/**
 * When the morning task digest goes out, as "HH:MM" on the business clock: an
 * hour before the working day starts, so 08:00 for the default 09:00 start. It
 * was a literal 08:00, which rang an hour into a day that opens at 07:00.
 * Clamped at 00:00: an hour before a 00:30 start is yesterday, outside the
 * digest's own date.
 */
export function morningDigestClock(): string {
  const minutes = Math.max(0, minutesOf(businessHours().start) - 60);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}

/** Add N business days (calendar walk skipping days off and holidays), preserving time of day. */
export function addBusinessDays(date: Date, days: number, zone: string = businessTimeZone()): Date {
  let result = new Date(date.getTime());
  let remaining = days;
  while (remaining > 0) {
    result = addZonedDays(result, 1, zone);
    if (isBusinessDay(result, zone)) remaining -= 1;
  }
  return result;
}

/** The business zone's calendar date (YYYY-MM-DD) for an instant. Single
 *  source for the worker's date-bucketing. */
export function businessDateString(
  date: Date = new Date(),
  zone: string = businessTimeZone(),
): string {
  return ymd(toZoned(date, zone));
}

/**
 * An instant as ISO 8601 on the business clock, with the zone's offset at that
 * instant: "2026-10-05T00:31:16+01:00". What the CSV exports write.
 *
 * They wrote `toISOString()`, UTC with a Z, while every screen shows the same
 * instant on this clock: an enquiry received at 00:31 in London went out dated
 * the 4th in a file named for the 5th. Still ISO with an offset, so
 * `new Date()`, `parseBusinessInstant` and any ISO parser read back the same
 * instant, to the second: the formatter has no milliseconds to give.
 */
export function businessIsoString(at: Date, zone: string = businessTimeZone()): string {
  const offset = offsetMsAt(at, zone);
  const wall = new Date(Math.floor(at.getTime() / 1000) * 1000 + offset).toISOString().slice(0, 19);
  const minutes = Math.abs(offset) / 60_000;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${wall}${offset < 0 ? "-" : "+"}${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}

/**
 * The business month (YYYY-MM) `offset` months away from the one `date` falls in.
 *
 * "This month" is the business calendar's for the same reason the day is: the
 * monthly figures are counted on it — a won or lost deal by its time in the
 * business zone, a date somebody typed as they typed it. Read off the UTC clock
 * it was last month for the first four hours of every month in Dubai, and next
 * month for the last seven or eight hours of every month in Los Angeles.
 */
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
 * 00:00 on the first day of the business week containing `date`, as an instant.
 *
 * The week a rep plans is the business zone's, not the container's: at 01:00
 * on a Monday in Dubai the server's UTC clock still says Sunday, and a week
 * computed there shows a rep last week's tasks for the first four hours of
 * this one. The team's first day (`business_week_start`, Monday until
 * somebody says) rather than the locale's, whatever days it works.
 */
export function businessWeekStart(date: Date = new Date(), zone: string = businessTimeZone()): Date {
  const p = toZoned(date, zone);
  return fromZoned(p.year, p.month, p.day - daysIntoWeek(p.weekday), 0, zone);
}

/**
 * Midnight on the business clock, `days` calendar days before the business day
 * `now` falls on: where every "last N days" report window starts.
 *
 * The reports used to start at `now() - N days`, an instant that moves all day,
 * while the Calls tab and lead_decisions started at business midnight, so two
 * tools asked for "90 days" counted different windows (Bastian's PRD
 * section 8 item 13). Calendar arithmetic on the zone's own date, not instant
 * arithmetic, so a daylight-saving change in between cannot move it an hour.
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

/**
 * The instant at which a `YYYY-MM-DD` business date reads `HH:MM` on the
 * business wall clock.
 *
 * This exists because the worker computed the same thing six times in two
 * different idioms — four as `T08:00:00+04:00` and two as `T02:00:00Z` minus
 * four hours — so a grep for the offset found only four of them, and the two
 * written the other way would have been left behind by any change to it.
 */
export function businessWallClock(
  dateStr: string,
  time: string,
  zone: string = businessTimeZone(),
): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  // Every part must be a real number. `?? ` is not enough: an empty date part
  // splits to [""], `Number("")` is 0 rather than nullish, and the fallbacks
  // would quietly hand back 1 January 1900 instead of an Invalid Date the
  // caller can refuse. `createTaskAction` has exactly that guard.
  if (![y, m, d, hh, mm].every((n) => Number.isFinite(n))) return new Date(NaN);
  return fromZoned(y as number, (m as number) - 1, d as number, hh as number, zone, mm as number);
}

/**
 * A time somebody typed (an agent over MCP, mostly), read the way the screens
 * read one.
 *
 * With an offset ("…Z", "…+02:00") it is exactly that instant. Without one it is
 * business wall-clock time: "2026-10-02T09:00" is nine in the morning where the
 * business is. A bare "2026-10-02" is that business day, and `bound` picks the
 * moment: its first instant ("start"), its last ("end"), or its close of
 * business ("close"), which is when a person means a thing is due "on Friday".
 * `new Date(s)` read the first two in the container's zone, UTC, so "Friday"
 * became 20:00 on Thursday in New York. Undefined when it is none of these.
 */
export function parseBusinessInstant(
  input: string,
  bound: "start" | "end" | "close",
  zone: string = businessTimeZone(),
): Date | undefined {
  const text = input.trim();
  // A date that does not exist ("2026-02-30", "2026-13-40") would roll over into
  // a real one rather than fail, with an offset or without.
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
 * When a meeting was agreed, from a date or a date and time. A bare date says
 * the day, not the moment: today is now, an earlier day its last instant. Its
 * first instant put the calls that booked it after the booking, so they
 * counted as the pipeline's (Bastian). A later date is left for the
 * caller to refuse.
 */
export function agreedAt(input: string, now: Date = new Date(), zone: string = businessTimeZone()): Date | undefined {
  const text = input.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text) && text === businessDateString(now, zone)) return now;
  return parseBusinessInstant(text, "end", zone);
}

/**
 * Earliest timestamp at or after `date` that falls inside the business-hours
 * send window (the working week except public holidays, the working hours local).
 */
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

/**
 * Whether a calendar date (YYYY-MM-DD) is one of the working week's days,
 * holidays aside: what a day-by-day chart shades as a day off.
 */
export function inBusinessWeek(date: string): boolean {
  return businessWeek().includes(new Date(`${date}T00:00:00Z`).getUTCDay());
}

/**
 * A business date (YYYY-MM-DD) the business works: a day of its week, not a
 * public holiday. What the reports set a period against and average over
 * (Bastian: "there is no outreach being done on Sat/Sun").
 */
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
