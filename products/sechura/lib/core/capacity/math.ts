import { addDays, daysBetween, weekdayOf, zonedMidnight, zonedParts, type Day } from "./time";
import { DEFAULT_WEEK_START, startOfWeek, type WeekStart } from "@/lib/core/workspace/clock";

/**
 * Client-safe. The server feeds it ONLY records the viewer can read, so a hidden record can never add to a
 * total shown here.
 */

/** Hours per weekday, Monday first. */
export type WeekHours = readonly [number, number, number, number, number, number, number];
export const DEFAULT_WEEK: WeekHours = [8, 8, 8, 8, 8, 0, 0];

export interface AbsenceSpan { id?: string; principalId: string; start: Day; end: Day }

export interface Calendar {
  capacity: ReadonlyMap<string, WeekHours>;
  absences: readonly AbsenceSpan[];
  /** The hours of someone with no capacity of their own: the workspace's working hours. Absent: DEFAULT_WEEK. */
  defaultWeek?: WeekHours;
}

const EPS = 1e-9;

export function weekOf(cal: Calendar, who: string): WeekHours {
  return cal.capacity.get(who) ?? cal.defaultWeek ?? DEFAULT_WEEK;
}

export function isAbsent(cal: Calendar, who: string, day: Day): boolean {
  return cal.absences.some((a) => a.principalId === who && a.start <= day && day <= a.end);
}

/** 0 while absent. */
export function availableHours(cal: Calendar, who: string, day: Day): number {
  return isAbsent(cal, who, day) ? 0 : weekOf(cal, who)[weekdayOf(day)]!;
}

/** The most hours on any weekday (8 by default). Used for whole-day jobs on a day off. */
export function fullDayHours(cal: Calendar, who: string): number {
  return Math.max(...weekOf(cal, who)) || DEFAULT_WEEK[0];
}

export const round1 = (n: number): number => Math.round(n * 10) / 10;

/** Only records the viewer can read; `hours` over the days `start` to `end`. */
export interface WorkItem { recordId: string; assignees: readonly string[]; start: Day; end: Day; hours: number }

export type Period = "day" | "week";

export interface WorkloadCell {
  start: Day; end: Day;
  assigned: number;
  /** Capacity minus absence for this period. */
  available: number;
  absentDays: number;
  over: boolean;
  recordIds: string[];
}
export interface WorkloadRow { principalId: string; cells: WorkloadCell[]; assigned: number; available: number; over: boolean }

/** Weeks start on the workspace's day (Monday by default). */
export function periods(from: Day, to: Day, period: Period, weekStart: WeekStart = DEFAULT_WEEK_START): Array<{ start: Day; end: Day }> {
  if (period === "day") return daysBetween(from, to).map((d) => ({ start: d, end: d }));
  const out: Array<{ start: Day; end: Day }> = [];
  for (let s = startOfWeek(from, weekStart); s <= to; s = addDays(s, 7)) {
    const start = s < from ? from : s;
    const e = addDays(s, 6);
    out.push({ start, end: e > to ? to : e });
  }
  return out;
}

/**
 * Split evenly between assignees, then over the assignee's WORKING days in the span. With no working day
 * at all, over every day of it, so effort is never silently dropped: it shows as over capacity.
 */
export function spreadItem(item: WorkItem, who: string, cal: Calendar): Map<Day, number> {
  const out = new Map<Day, number>();
  if (!item.assignees.length || !(item.hours > 0)) return out;
  const share = item.hours / item.assignees.length;
  const days = daysBetween(item.start, item.end < item.start ? item.start : item.end);
  const working = days.filter((d) => availableHours(cal, who, d) > 0);
  const target = working.length ? working : days;
  for (const d of target) out.set(d, share / target.length);
  return out;
}

export interface WorkloadInput {
  people: readonly string[];
  items: readonly WorkItem[];
  from: Day; to: Day; period: Period;
  calendar: Calendar;
  /** Where a week bucket starts. */
  weekStart?: WeekStart;
}

export function computeWorkload(input: WorkloadInput): WorkloadRow[] {
  const { calendar: cal } = input;
  const buckets = periods(input.from, input.to, input.period, input.weekStart);
  const bucketOf = new Map(buckets.flatMap((b, i) => daysBetween(b.start, b.end).map((d) => [d, i] as const)));
  return input.people.map((who) => {
    const cells: WorkloadCell[] = buckets.map((b) => {
      const days = daysBetween(b.start, b.end);
      return {
        start: b.start, end: b.end, assigned: 0, recordIds: [], over: false,
        available: days.reduce((n, d) => n + availableHours(cal, who, d), 0),
        absentDays: days.filter((d) => isAbsent(cal, who, d)).length,
      };
    });
    for (const item of input.items) {
      if (!item.assignees.includes(who)) continue;
      for (const [d, h] of spreadItem(item, who, cal)) {
        const i = bucketOf.get(d);
        if (i === undefined) continue;
        const c = cells[i]!;
        c.assigned += h;
        if (!c.recordIds.includes(item.recordId)) c.recordIds.push(item.recordId);
      }
    }
    for (const c of cells) c.over = c.assigned > c.available + EPS;
    const assigned = cells.reduce((n, c) => n + c.assigned, 0);
    const available = cells.reduce((n, c) => n + c.available, 0);
    return { principalId: who, cells, assigned, available, over: cells.some((c) => c.over) };
  });
}

/**
 * A timed job occupies [start, end). A day job occupies whole days, unless it carries a duration: then it
 * counts toward capacity but can't collide.
 */
export interface Placement {
  recordId: string;
  rowId: string;
  /** People rows get absence and capacity checks; resource rows only double-booking. */
  rowKind: "person" | "resource";
  /** Occupied interval (epoch ms), or null for untimed partial-day work. */
  interval: { start: number; end: number } | null;
  /** Hours per local day; `null` hours = a whole-day job without a duration (fills the day). */
  hoursByDay: ReadonlyMap<Day, number | null>;
}

export type Conflict =
  | { kind: "double_booked"; with: string[] }
  | { kind: "absent"; days: Day[] }
  | { kind: "over_capacity"; days: Day[] };

export function timedHours(start: number, end: number, tz: string): Map<Day, number> {
  const out = new Map<Day, number>();
  if (!(end > start)) return out;
  let day = zonedParts(start, tz).day;
  for (let guard = 0; guard < 400; guard++) {
    const a = zonedMidnight(day, tz);
    const next = addDays(day, 1);
    const b = zonedMidnight(next, tz);
    const overlap = Math.min(end, b) - Math.max(start, a);
    if (overlap > 0) out.set(day, overlap / 3_600_000);
    if (b >= end) break;
    day = next;
  }
  return out;
}

/**
 * double_booked: another job on the same row overlaps it in time
 * absent: a person row is away on a day the job touches
 * over_capacity: a person's jobs on a day add up to more than they can work
 */
export function detectConflicts(placements: readonly Placement[], cal: Calendar): Map<string, Conflict[]> {
  const out = new Map<string, Conflict[]>();
  const add = (id: string, c: Conflict) => {
    const list = out.get(id) ?? [];
    const same = list.find((x) => x.kind === c.kind);
    if (!same) list.push(c);
    else if (same.kind === "double_booked" && c.kind === "double_booked") same.with = [...new Set([...same.with, ...c.with])];
    else if (same.kind !== "double_booked" && c.kind === same.kind) same.days = [...new Set([...same.days, ...(c as { days: Day[] }).days])].sort();
    out.set(id, list);
  };

  const byRow = new Map<string, Placement[]>();
  for (const p of placements) byRow.set(p.rowId, [...(byRow.get(p.rowId) ?? []), p]);

  for (const [rowId, list] of byRow) {
    const timed = list.filter((p) => p.interval).sort((a, b) => a.interval!.start - b.interval!.start);
    for (let i = 0; i < timed.length; i++) {
      for (let j = i + 1; j < timed.length && timed[j]!.interval!.start < timed[i]!.interval!.end; j++) {
        if (timed[j]!.recordId === timed[i]!.recordId) continue;
        add(timed[i]!.recordId, { kind: "double_booked", with: [timed[j]!.recordId] });
        add(timed[j]!.recordId, { kind: "double_booked", with: [timed[i]!.recordId] });
      }
    }
    if (list[0]!.rowKind !== "person") continue;

    const load = new Map<Day, { hours: number; ids: string[] }>();
    for (const p of list) {
      const absentDays: Day[] = [];
      for (const [d, h] of p.hoursByDay) {
        if (isAbsent(cal, rowId, d)) absentDays.push(d);
        const hours = h ?? (weekOf(cal, rowId)[weekdayOf(d)]! || fullDayHours(cal, rowId));
        const cur = load.get(d) ?? { hours: 0, ids: [] };
        cur.hours += hours;
        cur.ids.push(p.recordId);
        load.set(d, cur);
      }
      if (absentDays.length) add(p.recordId, { kind: "absent", days: absentDays.sort() });
    }
    for (const [d, l] of load) {
      if (l.hours > availableHours(cal, rowId, d) + EPS) for (const id of l.ids) add(id, { kind: "over_capacity", days: [d] });
    }
  }
  return out;
}

export function dayLoad(placements: readonly Placement[], cal: Calendar, rowId: string, day: Day): { assigned: number; available: number } {
  let assigned = 0;
  for (const p of placements) {
    if (p.rowId !== rowId || !p.hoursByDay.has(day)) continue;
    const h = p.hoursByDay.get(day);
    assigned += h ?? (weekOf(cal, rowId)[weekdayOf(day)]! || fullDayHours(cal, rowId));
  }
  return { assigned, available: availableHours(cal, rowId, day) };
}
