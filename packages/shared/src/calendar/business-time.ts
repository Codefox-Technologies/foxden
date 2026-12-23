/**
 * Business-time arithmetic over a calendar with its own time zone. Pure, `Intl` only. The offset is resolved per
 * instant, so DST transitions are exact, including those at midnight (`zonedInstant`).
 */

import { zoneOffsetMs } from "../time/zone.ts";

/** A working interval within one local day, in minutes from local midnight: [start, end), 0 ≤ start < end ≤ 1440. */
export interface WorkingInterval {
  start: number;
  end: number;
}

export interface BusinessCalendar {
  /** IANA zone, e.g. `Europe/London`. */
  zone: string;
  /** Working intervals per weekday, index 0 = Sunday … 6 = Saturday; ascending, non-overlapping. Empty = not a working weekday. */
  week: ReadonlyArray<ReadonlyArray<WorkingInterval>>;
  /** Local calendar dates (`YYYY-MM-DD`) that are not worked, e.g. public holidays. */
  isHoliday?: (date: string) => boolean;
}
/** Round-the-clock, every day: business time equals elapsed time. */
export function allHours(zone = "UTC"): BusinessCalendar {
  const day = [{ start: 0, end: 1440 }];
  return { zone, week: [day, day, day, day, day, day, day] };
}

/** Throws on a malformed week (an SLA computed on one would be silently wrong). */
export function validateCalendar(cal: BusinessCalendar): void {
  if (cal.week.length !== 7) throw new Error("calendar week must have 7 days");
  zoneOffsetMs(cal.zone, 0); // throws RangeError on an unknown zone
  for (const day of cal.week) {
    let prev = -1;
    for (const iv of day) {
      if (!Number.isInteger(iv.start) || !Number.isInteger(iv.end) || iv.start < 0 || iv.end > 1440 || iv.start >= iv.end || iv.start < prev)
        throw new Error("calendar intervals must be ascending, non-overlapping minute ranges within a day");
      prev = iv.end;
    }
  }
}

export interface ZonedParts {
  year: number;
  month: number; // 0-based
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 0 = Sunday
}

/**
 * Milliseconds, positive east. NaN for an invalid instant: `formatToParts` THROWS on one, and a malformed date
 * must reach the caller as an Invalid Date.
 */
function offsetMsAt(instant: Date, zone: string): number {
  if (Number.isNaN(instant.getTime())) return NaN;
  return zoneOffsetMs(zone, instant.getTime());
}

/** Wall-clock fields in `zone`. */
export function zonedParts(date: Date, zone: string): ZonedParts {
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
 * The instant at which `zone` reads a wall clock. The first offset can come from the wrong side of a transition,
 * and which of the two candidates is right depends on the zone, so both are read back.
 * When neither reads as asked, the time falls in a spring-forward gap and the later instant is returned: the
 * backward one would put a day's start outside that day where the change is at midnight. In a repeated hour the
 * first is taken.
 * Out-of-range fields are normalised as `Date.UTC` does.
 */
export function zonedInstant(year: number, month: number, day: number, hour: number, zone: string, minute = 0): Date {
  const naive = Date.UTC(year, month, day, hour, minute);
  if (Number.isNaN(naive)) return new Date(NaN);

  const first = offsetMsAt(new Date(naive), zone);
  if (Number.isNaN(first)) return new Date(NaN);
  const early = naive - first;
  const second = offsetMsAt(new Date(early), zone);
  const late = naive - second;
  if (early === late) return new Date(early);

  // `Date.UTC` already normalised any out-of-range day, so compare against this, not the raw arguments.
  const want = new Date(naive);
  const readsBack = (instant: number): boolean => {
    const p = zonedParts(new Date(instant), zone);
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

/**
 * The same wall clock N calendar days later (N may be negative). Not `+ N * 24h`: a day is 23 or 25 hours across a
 * DST change.
 */
export function addZonedDays(date: Date, days: number, zone: string): Date {
  const p = zonedParts(date, zone);
  return zonedInstant(p.year, p.month, p.day + days, p.hour, zone, p.minute);
}

const two = (n: number) => String(n).padStart(2, "0");

/** The zone's calendar date (YYYY-MM-DD) for an instant. */
export function localDateString(date: Date, zone: string): string {
  const p = zonedParts(date, zone);
  return `${p.year}-${two(p.month + 1)}-${two(p.day)}`;
}

/** `YYYY-MM-DD` of a UTC-normalised (year, month, day). */
function ymd(year: number, month: number, day: number): { date: string; weekday: number; y: number; m: number; d: number } {
  const t = new Date(Date.UTC(year, month, day));
  const y = t.getUTCFullYear();
  const m = t.getUTCMonth();
  const d = t.getUTCDate();
  return { date: `${y}-${two(m + 1)}-${two(d)}`, weekday: t.getUTCDay(), y, m, d };
}

/** Monday 00:00 of the week containing `date`, in `zone`. */
export function weekStart(date: Date, zone: string): Date {
  const p = zonedParts(date, zone);
  // weekday is 0 = Sunday, so Sunday is six days into the week, not zero.
  const sinceMonday = (p.weekday + 6) % 7;
  return zonedInstant(p.year, p.month, p.day - sinceMonday, 0, zone);
}

/** The instant at which `YYYY-MM-DD` reads `HH:MM` in `zone`; Invalid Date on a malformed input. */
export function wallClock(dateStr: string, time: string, zone: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  // Every part must be a real number: `Number("")` is 0, not nullish.
  if (![y, m, d, hh, mm].every((n) => Number.isFinite(n))) return new Date(NaN);
  return zonedInstant(y as number, (m as number) - 1, d as number, hh as number, zone, mm as number);
}

const invalid = (d: Date) => Number.isNaN(d.getTime());

function worksOn(cal: BusinessCalendar, weekday: number, date: string): boolean {
  return (cal.week[weekday]?.length ?? 0) > 0 && !cal.isHoliday?.(date);
}

/** A working weekday that is not a holiday, in the calendar's zone. */
export function isBusinessDay(cal: BusinessCalendar, date: Date): boolean {
  if (invalid(date)) return false;
  const p = zonedParts(date, cal.zone);
  return worksOn(cal, p.weekday, ymd(p.year, p.month, p.day).date);
}

export function isWithinBusinessHours(cal: BusinessCalendar, date: Date): boolean {
  if (!isBusinessDay(cal, date)) return false;
  const p = zonedParts(date, cal.zone);
  const minute = p.hour * 60 + p.minute;
  return cal.week[p.weekday]!.some((iv) => minute >= iv.start && minute < iv.end);
}

/** Bound on day walks: a calendar with no business day in ~20 years is misconfigured, not slow. */
const MAX_WALK_DAYS = 366 * 20;
function walkExhausted(): never {
  throw new Error("business calendar has no working time in range");
}

/** Preserves the time of day. N ≤ 0 returns `date`. */
export function addBusinessDays(cal: BusinessCalendar, date: Date, days: number): Date {
  if (invalid(date)) return new Date(NaN);
  let result = new Date(date.getTime());
  let remaining = days;
  let walked = 0;
  while (remaining > 0) {
    result = addZonedDays(result, 1, cal.zone);
    if (isBusinessDay(cal, result)) remaining -= 1;
    if (++walked > MAX_WALK_DAYS) walkExhausted();
  }
  return result;
}

/** Signed business-day shift: like `addBusinessDays`, but N < 0 walks backwards. */
export function shiftBusinessDays(cal: BusinessCalendar, date: Date, days: number): Date {
  if (days >= 0) return addBusinessDays(cal, date, days);
  if (invalid(date)) return new Date(NaN);
  let result = new Date(date.getTime());
  let remaining = -days;
  let walked = 0;
  while (remaining > 0) {
    result = addZonedDays(result, -1, cal.zone);
    if (isBusinessDay(cal, result)) remaining -= 1;
    if (++walked > MAX_WALK_DAYS) walkExhausted();
  }
  return result;
}

/** The working intervals of the local day `offset` days after `date`'s local day, as instants. */
function dayIntervals(cal: BusinessCalendar, base: ZonedParts, offset: number): Array<{ start: number; end: number }> {
  const day = ymd(base.year, base.month, base.day + offset);
  if (!worksOn(cal, day.weekday, day.date)) return [];
  return cal.week[day.weekday]!.map((iv) => ({
    start: zonedInstant(day.y, day.m, day.d, 0, cal.zone, iv.start).getTime(),
    end: zonedInstant(day.y, day.m, day.d, 0, cal.zone, iv.end).getTime(),
  }));
}
/** Working time (ms) inside [from, to). 0 when `to` ≤ `from`. */
export function businessMsBetween(cal: BusinessCalendar, from: Date, to: Date): number {
  const a = from.getTime();
  const b = to.getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return NaN;
  if (b <= a) return 0;
  const base = zonedParts(from, cal.zone);
  let total = 0;
  // A day's intervals can start before `from` only on day 0; stop once a day starts after `to`.
  for (let i = 0; i <= MAX_WALK_DAYS + 2; i++) {
    const dayStart = zonedInstant(base.year, base.month, base.day + i, 0, cal.zone).getTime();
    if (dayStart >= b) return total;
    for (const iv of dayIntervals(cal, base, i)) {
      const s = Math.max(iv.start, a);
      const e = Math.min(iv.end, b);
      if (e > s) total += e - s;
    }
  }
  walkExhausted();
}

/**
 * `ms` = 0 is `start` itself, even outside working time: a target already used up is due now, not at the next
 * opening.
 */
export function addBusinessMs(cal: BusinessCalendar, start: Date, ms: number): Date {
  if (invalid(start) || !Number.isFinite(ms)) return new Date(NaN);
  if (ms <= 0) return new Date(start.getTime());
  const a = start.getTime();
  const base = zonedParts(start, cal.zone);
  let left = ms;
  for (let i = 0; i <= MAX_WALK_DAYS; i++) {
    for (const iv of dayIntervals(cal, base, i)) {
      const s = Math.max(iv.start, a);
      if (iv.end <= s) continue;
      const avail = iv.end - s;
      if (left <= avail) return new Date(s + left);
      left -= avail;
    }
  }
  walkExhausted();
}
