import type { CallTargetProgress } from "@/modules/targets/service";

interface CallTargetLine {
  label: string;
  actual: number;
  target: number | null;
  met: boolean;
  status: string;
  note: string | null;
}

/** The strip's words for a progress read, in the business's terms ("Outreach calls today 12 of 30"). */
export function callTargetLines({ set, workingDay, day, week }: CallTargetProgress): { day: CallTargetLine; week: CallTargetLine } {
  const met = (p: { target: number | null; left: number | null }) => p.target !== null && p.left === 0;
  const status = (p: { target: number | null; left: number | null }, none: string) =>
    p.target === null ? none : met(p) ? "Target met" : `${p.left} left`;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return {
    day: {
      label: "Outreach calls today", actual: day.actual, target: day.target, met: met(day),
      status: workingDay ? status(day, "No daily target yet") : "Not a working day",
      note: null,
    },
    week: {
      label: "Outreach calls this week", actual: week.actual, target: week.target, met: met(week),
      status: status(week, "No weekly target yet"),
      note: [
        week.targetFrom === "day" && `${set.day} a day × ${plural(week.workingDays, "working day")}`,
        week.daysMet !== null && `Daily target met on ${week.daysMet} of ${plural(week.workingDaysSoFar, "day")} so far`,
      ].filter(Boolean).join(" · ") || null,
    },
  };
}

/** The calling target beside the Overview's Outreach calls for its dates. */
export interface DatesCallTarget {
  /** Calls to aim for over the dates; null with no target, or no working day in them. */
  total: number | null;
  /** The target as set: "30 a day", or "150 a week" with no daily one. */
  rate: string;
}

/**
 * The calling target for the Overview's dates (Bastian: "Show the daily
 * targets next to the outreach numbers"): today's is the strip's daily one,
 * this week's the strip's weekly one, and any other dates take the daily
 * target on each of their working days (`workingDays`, the whole range's), or
 * a fifth of the weekly one with no daily one. Null with no target set.
 */
export function datesCallTarget({ set, day, week }: Pick<CallTargetProgress, "set" | "day" | "week">, range: string, workingDays: number): DatesCallTarget | null {
  if (set.day === null && set.week === null) return null;
  const rate = set.day !== null ? `${set.day} a day` : `${set.week} a week`;
  const total = range === "today" ? day.target : range === "this_week" || range === "week" ? week.target
    : set.day !== null ? set.day * workingDays : Math.round((set.week! * workingDays) / 5);
  return { total: total || null, rate };
}
