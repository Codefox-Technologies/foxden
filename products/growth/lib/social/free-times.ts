import type { PostingTime } from "@/lib/db/schema/social";
import { wallTimeToUtc, zoneDate } from "@/lib/time/zones";
import { QUEUE_LIMITS, QUEUE_REFUSE } from "./words";

/**
 * The composer and the server (inside the accounts' locks) use the same function. A time that does not happen when
 * the clocks go forward is the first minute after the gap; one that happens twice when they go back is the first.
 * Pure and client-safe.
 */

export interface Schedule {
  accountId: string;
  label: string;
  zone: string;
  times: readonly PostingTime[];
}

export type FreeTimes = { times: Date[] } | { error: string; reason: "no_times" | "none_free" };

const MINUTE = 60_000;
const DAY = 86_400_000;
/** So the time named is still ahead when it is pressed. */
const LEAD_MS = 2 * MINUTE;

const two = (n: number) => String(n).padStart(2, "0");
export const hhmm = (m: number): string => `${two(Math.floor(m / 60))}:${two(m % 60)}`;
/** Minutes after midnight from "09:05", or null. */
export const minutesOf = (t: string): number | null => {
  const hit = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(t);
  return hit ? Number(hit[1]) * 60 + Number(hit[2]) : null;
};

/** `(after, until]`, as minutes since 1970. */
export function scheduleInstants(s: Pick<Schedule, "zone" | "times">, after: Date, until: Date): Set<number> {
  const out = new Set<number>();
  if (!s.times.length) return out;
  const start = zoneDate(new Date(after.getTime() - DAY), s.zone);
  const days = Math.ceil((until.getTime() - after.getTime()) / DAY) + 3;
  for (let n = 0; n <= days; n++) {
    const d = new Date(Date.UTC(start.year, start.month - 1, start.day + n));
    const weekday = d.getUTCDay() || 7;
    const day = `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`;
    for (const t of s.times) {
      if (t.d !== weekday) continue;
      const at = wallTimeToUtc(day, hhmm(t.m), s.zone).at.getTime();
      if (at > after.getTime() && at <= until.getTime()) out.add(Math.floor(at / MINUTE));
    }
  }
  return out;
}

/**
 * `taken`: per account, the instants already taken on it (a post scheduled, waiting, going or gone); drafts never
 * take one.
 */
export function nextFreeTimes(input: { schedules: readonly Schedule[]; taken: Readonly<Record<string, readonly (Date | string | number)[]>>; from: Date; count?: number; horizonDays?: number }): FreeTimes {
  const { schedules, from } = input;
  const count = input.count ?? 1;
  const bare = schedules.find((s) => !s.times.length);
  if (!schedules.length) return { error: QUEUE_REFUSE.noneFree, reason: "none_free" };
  if (bare) return { error: QUEUE_REFUSE.noTimes(bare.label), reason: "no_times" };
  const after = new Date(from.getTime() + LEAD_MS - 1);
  const until = new Date(from.getTime() + (input.horizonDays ?? QUEUE_LIMITS.horizonDays) * DAY);
  const sets = schedules.map((s) => scheduleInstants(s, after, until));
  const busy = new Set<number>();
  for (const s of schedules) for (const t of input.taken[s.accountId] ?? []) busy.add(Math.floor(new Date(t).getTime() / MINUTE));
  const [first, ...rest] = sets;
  const free = [...first!].filter((m) => rest.every((set) => set.has(m)) && !busy.has(m)).sort((a, b) => a - b);
  if (!free.length) return { error: schedules.length > 1 ? QUEUE_REFUSE.noShared : QUEUE_REFUSE.noneFree, reason: "none_free" };
  return { times: free.slice(0, count).map((m) => new Date(m * MINUTE)) };
}
