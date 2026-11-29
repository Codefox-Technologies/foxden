import type { OverviewChannel, OverviewPeriod, OverviewTrendDay } from "@/lib/domain/overview";

/* The board's arithmetic, apart from the board — the split `components/list-view.ts`
   already makes for the inbox. Not a tidiness preference: `OverviewWorkspace.tsx`
   imports `next/link` and the suite's React components, and `next/link` does not
   resolve under `vitest.config.ts`'s node environment, so a helper that lives in
   the component is a helper no unit test can reach. */

export const PERIODS: [OverviewPeriod, string][] = [
  ["today", "Today"],
  ["7d", "7 days"],
  ["30d", "30 days"],
];

/** The period named the way a hint under a number has to name it. */
export const PERIOD_HINT: Record<OverviewPeriod, string> = {
  today: "today",
  "7d": "the last 7 days",
  "30d": "the last 30 days",
};

/** The channels a conversation arrives through, by the value its identity row holds. */
export const CHANNEL_NAMES: Record<string, string> = { web: "Web chat", whatsapp: "WhatsApp" };

const HOUR_MS = 3_600_000;

/**
 * A threshold as words a sentence can carry: "1 hour", "4 hours", "90 minutes". Whole hours read in hours,
 * anything else in minutes, and the unit is always said: the scope line once printed "a breach past 4".
 */
export function spanWords(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  const [count, unit] = minutes >= 60 && minutes % 60 === 0 ? [minutes / 60, "hour"] : [minutes, "minute"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** A subset of the suite's `StatTone` (react/feedback.tsx), which cannot be imported here. */
export type WaitTone = "neutral" | "good" | "warn" | "bad";

/**
 * The oldest waiting visitor's tone. An hour is the line the inbox and the
 * People page already draw ("waiting 1h+"), so the same hour is amber here
 * rather than a third threshold nobody can reconcile with either; four hours
 * is the inbox's next filter step and reads as bad.
 */
export function waitTone(oldestWaitingSince: string | null, now: number): WaitTone {
  if (!oldestWaitingSince) return "good";
  const waited = now - Date.parse(oldestWaitingSince);
  return waited >= 4 * HOUR_MS ? "bad" : waited >= HOUR_MS ? "warn" : "neutral";
}

export type TrendBar = OverviewTrendDay & { openedPct: number; resolvedPct: number };

/**
 * Each column's two bars as a percentage of the fortnight's busiest day, so
 * the two series are read against one scale. A non-zero count floors at 8%:
 * one conversation on a day whose busiest neighbour saw forty is 2.5% of the
 * height, which draws as nothing and reads as nothing happened.
 */
export function trendBars(trend: OverviewTrendDay[]): TrendBar[] {
  const max = Math.max(1, ...trend.flatMap((day) => [day.opened, day.resolved]));
  const pct = (value: number) => (value === 0 ? 0 : Math.max(8, Math.round((value / max) * 100)));
  return trend.map((day) => ({ ...day, openedPct: pct(day.opened), resolvedPct: pct(day.resolved) }));
}

export type ChannelShare = OverviewChannel & { share: number };

/** Each channel's share of the period's arrivals, for the bar behind its row. */
export function channelShares(channels: OverviewChannel[]): ChannelShare[] {
  const total = channels.reduce((sum, channel) => sum + channel.conversations, 0);
  return channels.map((channel) => ({
    ...channel,
    share: total ? Math.round((channel.conversations / total) * 100) : 0,
  }));
}
