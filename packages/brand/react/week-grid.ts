/**
 * The headless half of WeekGrid. Times are wall-clock minutes from midnight (0 to 1439) in the person's zone;
 * `wallClock` turns an instant into one.
 */

/** The hours a week grid draws: from `startHour` (inclusive) to `endHour` (the grid's bottom edge). */
export interface WeekWindow {
  /** The first hour drawn at the top, 0 to 23. */
  startHour: number;
  /** The hour at the bottom edge, after startHour, 1 to 24. */
  endHour: number;
}

/** The part of the window's height above `minute`, from 0 (the top) to 1 (the bottom), clamped to the window. */
export function minuteTop(minute: number, window: WeekWindow): number {
  const start = window.startHour * 60;
  const span = Math.max(1, (window.endHour - window.startHour) * 60);
  return Math.min(1, Math.max(0, (minute - start) / span));
}

/** The minute at a part of the window's height (a click 40% down), rounded to `step` minutes and kept in the window. */
export function topMinute(top: number, window: WeekWindow, step = 15): number {
  const start = window.startHour * 60;
  const span = (window.endHour - window.startHour) * 60;
  const raw = start + Math.min(1, Math.max(0, top)) * span;
  const rounded = Math.round(raw / step) * step;
  return Math.min(window.endHour * 60 - step, Math.max(start, rounded));
}

/** A day's thing, placed: its column among the things it collides with, how many share that slot, and its top. */
export interface WeekPlaced<T> {
  item: T;
  /** Its column in its group, from 0. */
  column: number;
  /** How many columns its group shares the day's width between. */
  columns: number;
  /** The part of the window's height above it (minuteTop). */
  top: number;
}

/**
 * One day's things, placed. A thing claims `span` minutes from its start (the height of its card, in the window's
 * minutes), so two that start closer than that collide; colliding things share the day's width in columns, each taking
 * the first column free at its start, and every thing in a group of collisions gets the group's column count.
 */
export function placeDay<T extends { id: string; minute: number }>(items: readonly T[], window: WeekWindow, span = 75): WeekPlaced<T>[] {
  const sorted = [...items].sort((a, b) => a.minute - b.minute || a.id.localeCompare(b.id));
  const out: WeekPlaced<T>[] = [];
  let group: WeekPlaced<T>[] = [];
  let ends: number[] = [];
  let groupEnd = -Infinity;
  const finish = () => {
    for (const placed of group) placed.columns = ends.length;
    group = [];
    ends = [];
  };
  for (const item of sorted) {
    if (item.minute >= groupEnd) finish();
    const free = ends.findIndex((end) => end <= item.minute);
    const column = free < 0 ? ends.length : free;
    ends[column] = item.minute + span;
    const placed: WeekPlaced<T> = { item, column, columns: 1, top: minuteTop(item.minute, window) };
    group.push(placed);
    out.push(placed);
    groupEnd = Math.max(groupEnd, item.minute + span);
  }
  finish();
  return out;
}

/** Where the line for now sits: the column of today among `days`, and its top; null when today is not in the week. */
export function nowPlace(now: { date: string; minute: number } | null, days: readonly string[], window: WeekWindow): { column: number; top: number } | null {
  if (!now) return null;
  const column = days.indexOf(now.date);
  return column < 0 ? null : { column, top: minuteTop(now.minute, window) };
}

const clocks = new Map<string, Intl.DateTimeFormat>();
/** An instant as the date and the minute of the day on the wall clock of `timeZone`, or null for a time that is not one. */
export function wallClock(instant: string | number | Date, timeZone = "UTC"): { date: string; minute: number } | null {
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) return null;
  let clock = clocks.get(timeZone);
  if (!clock) {
    clock = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    clocks.set(timeZone, clock);
  }
  const parts = clock.formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "0";
  return { date: `${part("year")}-${part("month")}-${part("day")}`, minute: Number(part("hour")) * 60 + Number(part("minute")) };
}
