import { dayLabel } from "@codefox/shared/format";
import type { Meeting } from "./types";

/**
 * The schedule: one ascending, day-first read of every meeting, the shape a
 * calendar's schedule page draws. Past and future share a single list, oldest
 * first, so the page can open anchored on what happens next and a scroll
 * reaches in either direction: up into history, down into what is coming.
 *
 * This replaces the Show menu's buckets (All / Upcoming / Done / Today / This
 * week): a meeting no longer has to be filed under one of them, it just sits
 * on the timeline where it belongs.
 */

export interface ScheduleDay {
  /** Local midnight of the day, ISO. Stable React key. */
  key: string;
  /** Local midnight of the day. */
  date: Date;
  /** Where the day sits against `now`: the page dims the past and marks today. */
  when: "past" | "today" | "future";
  /** "Today", "Tomorrow", "Monday 10 Sept", "10 Sept 2025" (shared `dayLabel`). */
  label: string;
  /** The day's meetings, soonest first. */
  items: Meeting[];
}

export function startOfDay(d: Date): Date {
  const s = new Date(d);
  s.setHours(0, 0, 0, 0);
  return s;
}

/** When the call ends, when its length is known; otherwise its start. */
function endMs(m: Meeting): number {
  const start = new Date(m.startedAt).getTime();
  return m.durationSec > 0 ? start + m.durationSec * 1000 : start;
}

/**
 * Ascending by start; the id breaks ties, so two meetings at the same minute
 * keep one order whatever order a refetch hands them back in.
 */
function byStart(a: Meeting, b: Meeting): number {
  const d = +new Date(a.startedAt) - +new Date(b.startedAt);
  return d !== 0 ? d : a.id.localeCompare(b.id);
}

/**
 * The meeting the schedule opens on: the first one that has not finished yet,
 * so a live call wins over a future slot. Cancelled meetings never anchor.
 * Null when everything on the list is behind us.
 */
export function anchorMeeting(meetings: Meeting[], now: Date = new Date()): Meeting | null {
  const ascending = [...meetings].sort(byStart);
  const end = now.getTime();
  return ascending.find((m) => m.status !== "cancelled" && endMs(m) > end) ?? null;
}

function scheduleDay(date: Date, now: Date): ScheduleDay {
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

/**
 * Group ascending by calendar day. Days keep first-appearance order, which for
 * an ascending input is chronological; within a day, agenda order.
 *
 * `withToday` puts today on the schedule even when nothing is booked on it,
 * in its place between yesterday and tomorrow: the now-line always has a day
 * to sit on, and "nothing today" is an answer the page should say out loud.
 */
export function buildSchedule(
  meetings: Meeting[],
  now: Date = new Date(),
  { withToday = false }: { withToday?: boolean } = {},
): ScheduleDay[] {
  const ascending = [...meetings].sort(byStart);
  const days: ScheduleDay[] = [];
  const byKey = new Map<string, ScheduleDay>();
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

/**
 * How many meetings one stretch of the schedule draws: a few screens, the
 * part someone is likely to read. The page draws more as the reader scrolls,
 * like a feed, so a calendar with years of meetings never renders them all.
 */
export const FEED_BUDGET = 40;

/**
 * From day `at`, walk in `dir` taking whole days until `budget` meetings are
 * in or the schedule ends; the index of the last day taken. A day is never
 * split, so the edge of a stretch always falls between two days.
 */
export function feedEdge(days: ScheduleDay[], at: number, dir: 1 | -1, budget: number = FEED_BUDGET): number {
  if (days.length === 0) return -1;
  let i = Math.max(0, Math.min(days.length - 1, at));
  let count = days[i]!.items.length;
  while (count < budget && i + dir >= 0 && i + dir < days.length) {
    i += dir;
    count += days[i]!.items.length;
  }
  return i;
}
