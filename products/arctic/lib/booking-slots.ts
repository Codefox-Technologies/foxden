/**
 * Pure: `now` and the busy times are arguments, so the public page and the re-check at booking agree. Times
 * are epoch milliseconds; only the weekly hours are wall-clock.
 */

import { isTimeZone, zoneOffsetMs, zoneWallToUtc } from "@codefox/shared/time/zone.ts";

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** Each `["09:00", "17:00"]`, in the link's time zone. */
type DayHours = Array<[string, string]>;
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

/** Applied on the way in and again when read. */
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
  /** Minutes kept clear on both sides of anything in the calendar. */
  bufferMin: number;
  /** Minutes from now to the soonest bookable time. */
  noticeMin: number;
  /** Days ahead. */
  horizonDays: number;
}

/** In epoch milliseconds. */
export interface Busy {
  start: number;
  end: number;
}

const MINUTE = 60_000;
const DAY = 86_400_000;
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
/** A stretch may end at midnight; "00:00" would also be a start. */
const END_OF_DAY = "24:00";

export { isTimeZone };

function minutesOf(hhmm: string): number | null {
  const m = HHMM.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Null unless every day is present and its stretches are in order, start before end, not overlapping. */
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

function wallTimeToUtc(timeZone: string, year: number, month: number, day: number, minutes: number): number {
  return zoneWallToUtc(timeZone, Date.UTC(year, month - 1, day, 0, minutes));
}

function zoneDate(timeZone: string, utcMs: number): { year: number; month: number; day: number } {
  const local = new Date(utcMs + zoneOffsetMs(timeZone, utcMs));
  return { year: local.getUTCFullYear(), month: local.getUTCMonth() + 1, day: local.getUTCDate() };
}

/** Back to back for a short meeting, every half hour for a long one. */
function slotStepMin(durationMin: number): number {
  return Math.min(durationMin, 30);
}

function taken(start: number, end: number, busy: readonly Busy[], bufferMs: number): boolean {
  return busy.some((b) => start < b.end + bufferMs && end > b.start - bufferMs);
}

/** Soonest first. `window` narrows the answer without changing which times exist. */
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
  // A day either side, so a zone far from UTC loses nothing at the edges.
  const first = zoneDate(rules.timeZone, earliest - DAY);
  const days = Math.ceil((latest - earliest) / DAY) + 3;
  for (let i = 0; i < days; i++) {
    // Arithmetic on the date, never on milliseconds: a day is 23 or 25 hours twice a year.
    const date = new Date(Date.UTC(first.year, first.month - 1, first.day + i));
    const weekday = WEEKDAYS[(date.getUTCDay() + 6) % 7]!;
    for (const [from, to] of rules.hours[weekday]) {
      const fromMin = minutesOf(from)!;
      const toMin = to === END_OF_DAY ? 24 * 60 : minutesOf(to)!;
      const open = wallTimeToUtc(rules.timeZone, date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), fromMin);
      const close = wallTimeToUtc(rules.timeZone, date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), toMin);
      // When the clocks go forward, a wall time in the skipped hour lands an hour off, so on such a day each start
      // is checked against the hours the host wrote.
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

export function isOpenSlot(rules: SlotRules, busy: readonly Busy[], now: number, start: number): boolean {
  return openSlots(rules, busy, now, { from: start, to: start }).includes(start);
}

const DAY_LABEL: Record<Weekday, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

/** An empty week says so: such a link offers nothing. */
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
