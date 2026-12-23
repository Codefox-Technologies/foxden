import { dayLabel } from "@codefox/shared/format";
import type { Meeting } from "./types";

export interface Scheduled {
  id: string;
  startedAt: string;
  durationSec: number;
  status: string;
  allDay?: boolean;
}

/** One ascending list of past and future, so the page can open on what comes next. */

export interface ScheduleDay<T extends Scheduled = Meeting> {
  /** Local midnight, ISO. */
  key: string;
  date: Date;
  when: "past" | "today" | "future";
  /** "Today", "Tomorrow", "Monday 10 Sept", "10 Sept 2025". */
  label: string;
  items: T[];
}

export function startOfDay(d: Date): Date {
  const s = new Date(d);
  s.setHours(0, 0, 0, 0);
  return s;
}

/** Its start when the length is unknown. */
function endMs(m: Scheduled): number {
  const start = new Date(m.startedAt).getTime();
  return m.durationSec > 0 ? start + m.durationSec * 1000 : start;
}

/** The id breaks ties, so the order never depends on how a refetch returns them. */
function byStart(a: Scheduled, b: Scheduled): number {
  const d = +new Date(a.startedAt) - +new Date(b.startedAt);
  return d !== 0 ? d : a.id.localeCompare(b.id);
}

/**
 * The first one not finished, so a live call wins. Never a cancelled meeting or an all-day event. Null when
 * everything is over.
 */
export function anchorMeeting<T extends Scheduled>(meetings: T[], now: Date = new Date()): T | null {
  const ascending = [...meetings].sort(byStart);
  const end = now.getTime();
  return ascending.find((m) => m.status !== "cancelled" && !m.allDay && endMs(m) > end) ?? null;
}

function scheduleDay<T extends Scheduled>(date: Date, now: Date): ScheduleDay<T> {
  const today = startOfDay(now).getTime();
  const t = date.getTime();
  return {
    key: date.toISOString(),
    date,
    when: t < today ? "past" : t === today ? "today" : "future",
    label: dayLabel(date, { now }),
    items: [],
  };
}

/** `withToday` puts today in its place even when empty, so the now-line has a day to sit on. */
export function buildSchedule<T extends Scheduled>(
  meetings: T[],
  now: Date = new Date(),
  { withToday = false }: { withToday?: boolean } = {},
): ScheduleDay<T>[] {
  const ascending = [...meetings].sort(byStart);
  const days: ScheduleDay<T>[] = [];
  const byKey = new Map<string, ScheduleDay<T>>();
  for (const m of ascending) {
    const date = startOfDay(new Date(m.startedAt));
    const key = date.toISOString();
    let day = byKey.get(key);
    if (!day) {
      day = scheduleDay(date, now);
      byKey.set(key, day);
      days.push(day);
    }
    day.items.push(m);
  }
  if (withToday) {
    const today = startOfDay(now);
    if (!byKey.has(today.toISOString())) {
      const at = days.findIndex((d) => d.date.getTime() > today.getTime());
      days.splice(at === -1 ? days.length : at, 0, scheduleDay(today, now));
    }
  }
  return days;
}

/** In meetings, a few screens: a calendar with years of them is never drawn whole. */
const FEED_BUDGET = 40;

/**
 * Whole days from `at` in `dir` until `budget` meetings are in; the index of the last day taken. A day is
 * never split.
 */
export function feedEdge(days: ScheduleDay<Scheduled>[], at: number, dir: 1 | -1, budget: number = FEED_BUDGET): number {
  if (days.length === 0) return -1;
  let i = Math.max(0, Math.min(days.length - 1, at));
  let count = days[i]!.items.length;
  while (count < budget && i + dir >= 0 && i + dir < days.length) {
    i += dir;
    count += days[i]!.items.length;
  }
  return i;
}

/** Negative is the past. */
function dayDiff(iso: string, now: Date): number {
  const ms = startOfDay(new Date(iso)).getTime() - startOfDay(now).getTime();
  return Math.round(ms / 86_400_000);
}

function isPending(m: Meeting, now: Date): boolean {
  if (new Date(m.startedAt) > now) return true;
  // An import whose start just passed is still waiting for the dispatch sweep.
  return m.status === "upcoming" && dayDiff(m.startedAt, now) === 0;
}

/**
 * Also list_meetings' status='upcoming'. Not a cancelled call, nor an import from a past day that was never
 * joined.
 */
export function isUpcoming(m: Meeting, now: Date): boolean {
  if (m.status === "cancelled") return false;
  const diff = dayDiff(m.startedAt, now);
  return diff > 0 || (diff === 0 && isPending(m, now));
}
