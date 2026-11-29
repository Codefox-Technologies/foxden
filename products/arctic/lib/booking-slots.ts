/**
 * Which times a booking link offers: a person's weekly hours in their own time
 * zone, minus what is already in their calendar.
 *
 * Pure, with no clock and no I/O: `now` and the busy times are arguments, so
 * the same function answers the public page, the re-check when somebody books,
 * and the tests. Times are epoch milliseconds throughout; only the weekly hours
 * are wall-clock, and `wallTimeToUtc` is the one place a zone is applied.
 */

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** One day's open stretches, each `["09:00", "17:00"]`, in the link's time zone. */
export type DayHours = Array<[string, string]>;
export type WeeklyHours = Record<Weekday, DayHours>;

export const DEFAULT_HOURS: WeeklyHours = {
  mon: [["09:00", "17:00"]],
  tue: [["09:00", "17:00"]],
  wed: [["09:00", "17:00"]],
  thu: [["09:00", "17:00"]],
  fri: [["09:00", "17:00"]],
  sat: [],
  sun: [],
};

/** The limits a link's numbers are held to, on the way in and again when read. */
export const BOOKING_LIMITS = {
  durationMin: { min: 5, max: 480 },
  bufferMin: { min: 0, max: 240 },
  noticeMin: { min: 0, max: 60 * 24 * 30 },
  horizonDays: { min: 1, max: 60 },
  stretchesPerDay: 4,
} as const;

export interface SlotRules {
  durationMin: number;
  timeZone: string;
  hours: WeeklyHours;
  /** Kept clear on both sides of anything already in the calendar. */
  bufferMin: number;
  /** The soonest a time can be booked, from now. */
  noticeMin: number;
  /** How far ahead the link offers times. */
  horizonDays: number;
}

/** A stretch of calendar that is taken, in epoch milliseconds. */
export interface Busy {
  start: number;
  end: number;
}

const MINUTE = 60_000;
const DAY = 86_400_000;
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
/** A stretch may end at midnight, written the only way that is not also its start. */
const END_OF_DAY = "24:00";

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function minutesOf(hhmm: string): number | null {
  const m = HHMM.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * Weekly hours from something a browser or a database row handed over, or null
 * when it is not weekly hours: every day present, each stretch a start before
 * its end, stretches in order and not overlapping.
 */
export function parseWeeklyHours(raw: unknown): WeeklyHours | null {
  if (!raw || typeof raw !== "object") return null;
  const out = {} as WeeklyHours;
  for (const day of WEEKDAYS) {
    const stretches = (raw as Record<string, unknown>)[day];
    if (!Array.isArray(stretches) || stretches.length > BOOKING_LIMITS.stretchesPerDay) return null;
    const clean: DayHours = [];
    let previousEnd = -1;
    for (const stretch of stretches) {
      if (!Array.isArray(stretch) || stretch.length !== 2) return null;
      const [from, to] = stretch as unknown[];
      if (typeof from !== "string" || typeof to !== "string") return null;
      const start = minutesOf(from);
      const end = to === END_OF_DAY ? 24 * 60 : minutesOf(to);
      if (start === null || end === null || start >= end || start < previousEnd) return null;
      previousEnd = end;
      clean.push([from, to]);
    }
    out[day] = clean;
  }
  return out;
}

// Building a formatter costs far more than using one, and a page of slots asks thousands of times.
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** How far a zone's wall clock is ahead of UTC at one instant, in milliseconds. */
function zoneOffsetMs(timeZone: string, utcMs: number): number {
  const parts = formatterFor(timeZone).formatToParts(new Date(utcMs));
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const wall = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
  return wall - Math.floor(utcMs / 1000) * 1000;
}

/**
 * The instant a wall-clock time happens in a zone. Two passes, because the
 * offset that applies is the one at the answer, not at the first guess; a day
 * the clocks change is the case the second pass exists for.
 */
export function wallTimeToUtc(timeZone: string, year: number, month: number, day: number, minutes: number): number {
  const wall = Date.UTC(year, month - 1, day, 0, minutes);
  const guess = wall - zoneOffsetMs(timeZone, wall);
  return wall - zoneOffsetMs(timeZone, guess);
}

/** The calendar date it is in a zone at one instant. */
export function zoneDate(timeZone: string, utcMs: number): { year: number; month: number; day: number } {
  const local = new Date(utcMs + zoneOffsetMs(timeZone, utcMs));
  return { year: local.getUTCFullYear(), month: local.getUTCMonth() + 1, day: local.getUTCDate() };
}

/** Slots start this far apart: back to back for a short meeting, every half hour for a long one. */
export function slotStepMin(durationMin: number): number {
  return Math.min(durationMin, 30);
}

function taken(start: number, end: number, busy: readonly Busy[], bufferMs: number): boolean {
  return busy.some((b) => start < b.end + bufferMs && end > b.start - bufferMs);
}

/**
 * Every start time the link offers, soonest first. `window` narrows the answer
 * to starts inside it (the page asks for a month at a time; a booking asks for
 * one instant), without changing which times exist.
 */
export function openSlots(
  rules: SlotRules,
  busy: readonly Busy[],
  now: number,
  window?: { from: number; to: number },
): number[] {
  const duration = rules.durationMin * MINUTE;
  const step = slotStepMin(rules.durationMin) * MINUTE;
  const buffer = rules.bufferMin * MINUTE;
  const earliest = Math.max(now + rules.noticeMin * MINUTE, window?.from ?? -Infinity);
  const latest = Math.min(now + rules.horizonDays * DAY, window?.to ?? Infinity);
  if (earliest > latest) return [];

  const out: number[] = [];
  // A day either side of the range, so a zone far from UTC loses no stretch at its edges.
  const first = zoneDate(rules.timeZone, earliest - DAY);
  const days = Math.ceil((latest - earliest) / DAY) + 3;
  for (let i = 0; i < days; i++) {
    // Calendar arithmetic on the date, never on milliseconds: a day is 23 or 25 hours twice a year.
    const date = new Date(Date.UTC(first.year, first.month - 1, first.day + i));
    const weekday = WEEKDAYS[(date.getUTCDay() + 6) % 7]!;
    for (const [from, to] of rules.hours[weekday]) {
      const fromMin = minutesOf(from)!;
      const toMin = to === END_OF_DAY ? 24 * 60 : minutesOf(to)!;
      const open = wallTimeToUtc(rules.timeZone, date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), fromMin);
      const close = wallTimeToUtc(rules.timeZone, date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), toMin);
      // The day the clocks go forward, a wall time inside the skipped hour does not exist and lands
      // an hour off. Only on such a day (the zone's offset differs across the stretch) is each start
      // checked against the hours the host actually wrote.
      const clocksChange = zoneOffsetMs(rules.timeZone, open) !== zoneOffsetMs(rules.timeZone, close);
      for (let start = open; start + duration <= close; start += step) {
        if (start < earliest || start > latest) continue;
        if (clocksChange) {
          const wall = new Date(start + zoneOffsetMs(rules.timeZone, start));
          const minute = wall.getUTCHours() * 60 + wall.getUTCMinutes();
          if (wall.getUTCDate() !== date.getUTCDate() || minute < fromMin || minute + rules.durationMin > toMin) continue;
        }
        if (!taken(start, start + duration, busy, buffer)) out.push(start);
      }
    }
  }
  return out;
}

/** Whether one exact start is a time the link offers right now. */
export function isOpenSlot(rules: SlotRules, busy: readonly Busy[], now: number, start: number): boolean {
  return openSlots(rules, busy, now, { from: start, to: start }).includes(start);
}

const DAY_LABEL: Record<Weekday, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

/**
 * A week's hours as one line a person reads at a glance: "Mon to Fri, 09:00 to
 * 17:00", with days that share the same hours run together. An empty week says
 * so, because a link with no hours offers nothing and should look like it.
 */
export function summariseHours(hours: WeeklyHours): string {
  const runs: Array<{ from: Weekday; to: Weekday; text: string }> = [];
  for (const day of WEEKDAYS) {
    const text = hours[day].map(([a, b]) => `${a} to ${b}`).join(" and ");
    const last = runs.at(-1);
    if (!text) continue;
    // Only neighbours join: Monday and Wednesday with Tuesday off are two runs.
    if (last && last.text === text && WEEKDAYS.indexOf(last.to) === WEEKDAYS.indexOf(day) - 1) last.to = day;
    else runs.push({ from: day, to: day, text });
  }
  if (runs.length === 0) return "No hours set";
  return runs
    .map((r) => `${r.from === r.to ? DAY_LABEL[r.from] : `${DAY_LABEL[r.from]} to ${DAY_LABEL[r.to]}`}, ${r.text}`)
    .join("; ");
}
