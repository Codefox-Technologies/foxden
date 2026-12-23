import { formatDuration } from "@codefox/shared/format/index.ts";

export const DASH = "—";

export type Period = "today" | "yesterday" | "week" | "last-week" | "month" | "custom";
export const PERIODS: { value: Period; label: string; words: string }[] = [
  { value: "today", label: "Today", words: "today" }, { value: "yesterday", label: "Yesterday", words: "yesterday" },
  { value: "week", label: "This week", words: "this week" }, { value: "last-week", label: "Last week", words: "last week" },
  { value: "month", label: "This month", words: "this month" }, { value: "custom", label: "Choose dates", words: "in these dates" },
];
export const periodWords = (p: Period) => PERIODS.find(x => x.value === p)?.words ?? "";

export function clock(ms: number | null): string {
  return ms === null ? DASH : formatDuration(ms / 1000, { style: "clock" });
}

export function spent(ms: number | null): string {
  if (ms === null) return DASH;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return ms > 0 ? "under 1 min" : "0 min";
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

/** A share as a whole percent: never 100% unless every one counted, never 0% unless none did. Nothing to divide by is a dash. */
export function percent(num: number, den: number): string {
  if (!den) return DASH;
  let p = Math.round((num / den) * 100);
  if (p === 100 && num < den) p = 99;
  if (p === 0 && num > 0) p = 1;
  return `${p}%`;
}

/** Past this the figures are greyed: a stale board that looks live is worse than none. */
const STALE_AFTER_MS = 60_000;
export function freshness(now: number, fetchedAt: number, lagMs: number): { stale: boolean; text: string } {
  if (lagMs > STALE_AFTER_MS) return { stale: true, text: "Still catching up" };
  const age = Math.max(0, now - fetchedAt) + Math.max(0, lagMs), minutes = Math.floor(age / 60_000);
  return { stale: age > STALE_AFTER_MS, text: minutes < 1 ? "Updated just now" : `Updated ${minutes} ${minutes === 1 ? "minute" : "minutes"} ago` };
}

export function callsHref(view: { period: Period; from?: string; to?: string; agent?: string }, filter: { outcome?: string; direction?: "inbound" | "outbound" }): string {
  const p = new URLSearchParams({ period: view.period });
  if (view.period === "custom" && view.from && view.to) { p.set("from", view.from); p.set("to", view.to); }
  if (filter.outcome) p.set("outcome", filter.outcome);
  if (filter.direction) p.set("direction", filter.direction);
  if (view.agent) p.set("agent", view.agent);
  return `/calls?${p}`;
}

export function hourly(slots: { start: string; value: number; open?: boolean | null }[], zone: string): { label: string; value: number }[] {
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", hourCycle: "h23" });
  const hours: { label: string; value: number; used: boolean }[] = [];
  for (const s of slots) {
    const label = `${fmt.format(Date.parse(s.start))}:00`, last = hours.at(-1);
    const used = s.value > 0 || s.open === true;
    if (last?.label === label) { last.value += s.value; last.used ||= used; } else hours.push({ label, value: s.value, used });
  }
  if (!hours.some(h => h.value > 0)) return [];
  const first = hours.findIndex(h => h.used), end = hours.findLastIndex(h => h.used);
  return hours.slice(first, end + 1).map(({ label, value }) => ({ label, value }));
}

export const dayLabel = (date: string, many: boolean) => {
  const at = Date.parse(`${date}T12:00:00Z`);
  if (!many) return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric" }).format(at);
  return date.endsWith("-01") ? new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" }).format(at) : String(Number(date.slice(8)));
};

export function withinWords(thresholds: number[]): string {
  const list = [...new Set(thresholds)].sort((a, b) => a - b);
  return list.length ? `${list.join(" or ")} seconds` : "the queue's time";
}
