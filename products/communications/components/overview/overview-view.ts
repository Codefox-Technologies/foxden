import type { OverviewChannel, OverviewPeriod } from "@/lib/domain/overview";

/*
 * Apart from `OverviewWorkspace.tsx` because that imports `next/link`, which does not resolve in the node
 * test environment.
 */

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
export const CHANNEL_NAMES: Record<string, string> = { web: "Web chat", whatsapp: "WhatsApp", email: "Email" };

const HOUR_MS = 3_600_000;

export function spanWords(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  const [count, unit] = minutes >= 60 && minutes % 60 === 0 ? [minutes / 60, "hour"] : [minutes, "minute"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** A subset of the suite's `StatTone` (react/feedback.tsx), which cannot be imported here. */
type WaitTone = "neutral" | "good" | "warn" | "bad";

export function waitTone(oldestWaitingSince: string | null, now: number): WaitTone {
  if (!oldestWaitingSince) return "good";
  const waited = now - Date.parse(oldestWaitingSince);
  return waited >= 4 * HOUR_MS ? "bad" : waited >= HOUR_MS ? "warn" : "neutral";
}

type ChannelShare = OverviewChannel & { share: number };

/** Each channel's share of the period's arrivals, for the bar behind its row. */
export function channelShares(channels: OverviewChannel[]): ChannelShare[] {
  const total = channels.reduce((sum, channel) => sum + channel.conversations, 0);
  return channels.map((channel) => ({
    ...channel,
    share: total ? Math.round((channel.conversations / total) * 100) : 0,
  }));
}
