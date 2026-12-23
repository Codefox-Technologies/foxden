import type { Refused } from "@/lib/access/manage";
import type { RepeatEvery } from "@/lib/db/schema/social";
import { wallTimeToUtc } from "@/lib/time/zones";

export const REPEAT_EVERY = ["week", "2_weeks", "4_weeks", "month", "series"] as const;
export const REPEAT_LIMITS = { min: 2, max: 12, gapDays: 7, aheadDays: 366 } as const;

export const REPEAT_REFUSE = {
  every: "Say how often: week, 2_weeks, 4_weeks, month, or series (the series' day).",
  times: `Repeat it ${REPEAT_LIMITS.min} to ${REPEAT_LIMITS.max} times in all.`,
  gap: `Repeats go at least ${REPEAT_LIMITS.gapDays} days apart.`,
  ahead: "The last repeat would be more than a year ahead: fewer times, or less often.",
  noSeries: "This post is in no series with a day: choose week, 2 weeks, 4 weeks or month.",
  draft: "Only a draft is repeated: take it off the schedule first.",
  first: "Give the first time, a moment to come.",
  zone: 'Give the clock the times are on, such as "Europe/London".',
  changed: "Someone changed this post a moment ago. Look at it again, then repeat it.",
  stopNone: "This post is not one of a set of repeats.",
} as const;

const DAY_MS = 86_400_000;
const two = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${two(m)}-${two(d)}`;
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/**
 * A 31st on a shorter month takes its last day. Each is that time on that clock, so 09:00 stays 09:00 across a change
 * of the clocks. Pure and client-safe.
 */
export function repeatDates(input: { every: RepeatEvery; times: number; firstDay: string; time: string; zone: string; seriesWeekday?: number | null; now?: Date }): Refused | Date[] {
  const { every, times, time, zone } = input;
  if (!(REPEAT_EVERY as readonly string[]).includes(every)) return { error: REPEAT_REFUSE.every };
  if (!Number.isInteger(times) || times < REPEAT_LIMITS.min || times > REPEAT_LIMITS.max) return { error: REPEAT_REFUSE.times };
  const [y, m, d] = input.firstDay.split("-").map(Number) as [number, number, number];
  let days: string[];
  if (every === "month") {
    days = Array.from({ length: times }, (_, k) => {
      const mm = ((m - 1 + k) % 12) + 1;
      const yy = y + Math.floor((m - 1 + k) / 12);
      return ymd(yy, mm, Math.min(d, lastDay(yy, mm)));
    });
  } else {
    const step = every === "2_weeks" ? 14 : every === "4_weeks" ? 28 : 7;
    let start = Date.UTC(y, m - 1, d);
    if (every === "series") {
      if (!input.seriesWeekday) return { error: REPEAT_REFUSE.noSeries };
      const dow = new Date(start).getUTCDay() || 7;
      start += ((input.seriesWeekday - dow + 7) % 7) * DAY_MS;
    }
    days = Array.from({ length: times }, (_, k) => {
      const t = new Date(start + k * step * DAY_MS);
      return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
    });
  }
  const at = days.map((day) => wallTimeToUtc(day, time, zone).at);
  for (let i = 1; i < at.length; i++) if (at[i]!.getTime() - at[i - 1]!.getTime() < REPEAT_LIMITS.gapDays * DAY_MS - 2 * 3_600_000) return { error: REPEAT_REFUSE.gap };
  const now = input.now ?? new Date();
  if (at.at(-1)!.getTime() - now.getTime() > REPEAT_LIMITS.aheadDays * DAY_MS) return { error: REPEAT_REFUSE.ahead };
  return at;
}

