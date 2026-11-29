import { RETRY_LIMITS } from "@/lib/campaigns/types";

/**
 * Stage 8b-2: a retry rule's delay ladder on Settings → Campaigns — typed as minutes, hours or days ("15m, 1h, 1d"; a bare
 * number is minutes) and said back the same way. The API takes whole minutes (`RetryRule.delaysMinutes`) and checks the
 * bounds again; these words only catch a slip before it is sent.
 */
const UNITS: Record<string, number> = { m: 1, min: 1, mins: 1, minute: 1, minutes: 1, h: 60, hr: 60, hrs: 60, hour: 60, hours: 60, d: 1440, day: 1440, days: 1440 };

export function parseDelays(text: string): { minutes: number[] } | { problem: string } {
  const tokens = text.trim().toLowerCase().match(/\d+(?:\.\d+)?\s*[a-z]*|[^\s,]+/g) ?? [];
  if (!tokens.length) return { problem: "Give at least one delay, like 15m, 1h or 1d." };
  const minutes: number[] = [];
  for (const token of tokens) {
    const m = /^(\d+(?:\.\d+)?)\s*([a-z]*)$/.exec(token.trim());
    const unit = m ? (m[2] ? UNITS[m[2]] : 1) : undefined;
    if (!m || !unit) return { problem: `“${token.trim()}” isn’t a delay. Write minutes, hours or days, like 15m, 1h or 1d.` };
    minutes.push(Math.round(Number(m[1]) * unit));
  }
  if (minutes.length > RETRY_LIMITS.delays) return { problem: `At most ${RETRY_LIMITS.delays} delays.` };
  if (minutes.some(n => n < RETRY_LIMITS.minDelayMinutes || n > RETRY_LIMITS.maxDelayMinutes)) return { problem: "Each delay is between 10 minutes and 30 days." };
  return { minutes };
}

/** The ladder as it would be typed: each delay in its largest whole unit. */
export function delaysText(minutes: readonly number[]): string {
  return minutes.map(n => n % 1440 === 0 ? `${n / 1440}d` : n % 60 === 0 ? `${n / 60}h` : `${n}m`).join(", ");
}

/** One delay in words: "15 minutes", "1 hour", "1 h 30 min", "3 days". */
export function delayWords(n: number): string {
  const plural = (v: number, one: string) => `${v} ${one}${v === 1 ? "" : "s"}`;
  if (n % 1440 === 0) return plural(n / 1440, "day");
  if (n % 60 === 0) return plural(n / 60, "hour");
  if (n < 60) return plural(n, "minute");
  return n < 1440 ? `${Math.floor(n / 60)} h ${n % 60} min` : `${Math.floor(n / 1440)} d ${Math.round((n % 1440) / 60)} h`;
}
