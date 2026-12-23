/** Every day is a UTC day, as revenue's are. */
import { daySpanWords } from "@/lib/time/words";
import { isDay } from "@/lib/time/zones";

export const PERIODS = ["today", "7d", "30d", "90d", "12m", "this_month", "last_month"] as const;
export type NamedPeriod = (typeof PERIODS)[number];
export type Period = NamedPeriod | { from: string; to: string };
export const COMPARES = ["none", "previous", "year"] as const;
export type Compare = (typeof COMPARES)[number];
export const MAX_RANGE_DAYS = 731;

export interface Range {
  from: string;
  to: string;
}

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const at = (d: string) => new Date(`${d}T00:00:00Z`).getTime();

export const daysIn = (r: Range): number => Math.round((at(r.to) - at(r.from)) / DAY) + 1;

export function daysOf(r: Range): string[] {
  return Array.from({ length: daysIn(r) }, (_, i) => iso(at(r.from) + i * DAY));
}

export function periodRange(p: Period, now = new Date()): Range {
  const today = iso(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const back = (n: number) => ({ from: iso(at(today) - (n - 1) * DAY), to: today });
  if (typeof p === "object") return p;
  switch (p) {
    case "today":
      return { from: today, to: today };
    case "7d":
      return back(7);
    case "30d":
      return back(30);
    case "90d":
      return back(90);
    case "12m":
      return { from: iso(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1)), to: today };
    case "this_month":
      return { from: `${today.slice(0, 7)}-01`, to: today };
    case "last_month": {
      const first = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1);
      return { from: iso(first), to: iso(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - DAY) };
    }
  }
}

/** The range a comparison reads: the same number of days just before, or the same days a year before; null for none. */
export function compareRange(r: Range, c: Compare): Range | null {
  if (c === "none") return null;
  if (c === "previous") {
    const n = daysIn(r);
    return { from: iso(at(r.from) - n * DAY), to: iso(at(r.from) - DAY) };
  }
  const year = (d: string) => {
    const t = new Date(at(d));
    const y = new Date(Date.UTC(t.getUTCFullYear() - 1, t.getUTCMonth(), t.getUTCDate()));
    // 29 February a year before is 28 February.
    return y.getUTCMonth() === t.getUTCMonth() ? iso(y.getTime()) : iso(Date.UTC(t.getUTCFullYear() - 1, t.getUTCMonth() + 1, 0));
  };
  return { from: year(r.from), to: year(r.to) };
}

export function readPeriod(raw: unknown, from?: unknown, to?: unknown): Period | { error: string } {
  if (from !== undefined || to !== undefined) {
    if (!isDay(from) || !isDay(to)) return { error: "Give from and to as two days, such as 2026-11-01 and 2026-11-30." };
    if (to < from) return { error: "The period's end comes before its start." };
    if (daysIn({ from, to }) > MAX_RANGE_DAYS) return { error: `A period is at most ${MAX_RANGE_DAYS} days.` };
    return { from, to };
  }
  if (raw === undefined || raw === null || raw === "") return "30d";
  if (typeof raw === "string" && (PERIODS as readonly string[]).includes(raw)) return raw as NamedPeriod;
  if (raw === 7 || raw === 30 || raw === 90 || raw === "7" || raw === "30" || raw === "90") return `${Number(raw)}d` as NamedPeriod;
  return { error: `A period is one of ${PERIODS.join(", ")}, or from and to.` };
}

export function readCompare(raw: unknown): Compare | { error: string } {
  if (raw === undefined || raw === null || raw === "") return "none";
  if (typeof raw === "string" && (COMPARES as readonly string[]).includes(raw)) return raw as Compare;
  return { error: `A comparison is one of ${COMPARES.join(", ")}.` };
}

export function periodWords(p: Period): string {
  if (typeof p === "object") return daySpanWords(p.from, p.to);
  return { today: "Today", "7d": "Last 7 days", "30d": "Last 30 days", "90d": "Last 90 days", "12m": "Last 12 months", this_month: "This month", last_month: "Last month" }[p];
}
