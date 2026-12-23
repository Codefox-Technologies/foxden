import { formatDate } from "@codefox/shared/format";
import { nextMonthly, nextWeekly, zoneDate } from "@/lib/time/zones";

/**
 * When a Results mail goes, and which period it holds: the week (Monday to Sunday) or month that just ended in the
 * company's business time zone. A period's key names it once (`2026-W48`, `2026-11`), so a mail goes once a period
 * whatever retries or workers do.
 */

export type Frequency = "weekly" | "monthly";
export interface Schedule {
  frequency: Frequency;
  weekday: number;
  hour: number;
  timeZone: string;
}

const hh = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

export function nextSendAt(s: Schedule, after: Date): Date {
  return s.frequency === "weekly" ? nextWeekly(after, s.weekday, hh(s.hour), s.timeZone) : nextMonthly(after, 1, hh(s.hour), s.timeZone);
}

const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const shift = (y: number, m: number, d: number, days: number) => {
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
};

export function isoWeek(y: number, m: number, d: number): { year: number; week: number } {
  const t = new Date(Date.UTC(y, m - 1, d));
  const dow = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dow);
  const first = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return { year: t.getUTCFullYear(), week: Math.ceil(((t.getTime() - first.getTime()) / 86_400_000 + 1) / 7) };
}

export interface Period {
  key: string;
  /** In the zone's calendar. */
  from: string;
  to: string;
}

/** The week or month that ended before it, in the mail's zone. */
export function periodBefore(s: Pick<Schedule, "frequency" | "timeZone">, at: Date): Period {
  const z = zoneDate(at, s.timeZone);
  if (s.frequency === "monthly") {
    const first = new Date(Date.UTC(z.year, z.month - 2, 1));
    const y = first.getUTCFullYear();
    const m = first.getUTCMonth() + 1;
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { key: `${y}-${String(m).padStart(2, "0")}`, from: iso(y, m, 1), to: iso(y, m, last) };
  }
  const monday = shift(z.year, z.month, z.day, 1 - z.weekday);
  const start = shift(monday.y, monday.m, monday.d, -7);
  const end = shift(monday.y, monday.m, monday.d, -1);
  const w = isoWeek(start.y, start.m, start.d);
  return { key: `${w.year}-W${String(w.week).padStart(2, "0")}`, from: iso(start.y, start.m, start.d), to: iso(end.y, end.m, end.d) };
}

export function periodBeforePeriod(s: Pick<Schedule, "frequency">, p: Period): Pick<Period, "from" | "to"> {
  const [y, m, d] = p.from.split("-").map(Number) as [number, number, number];
  if (s.frequency === "monthly") {
    const first = new Date(Date.UTC(y, m - 2, 1));
    const last = new Date(Date.UTC(y, m - 1, 0));
    return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
  }
  const start = shift(y, m, d, -7);
  const end = shift(y, m, d, -1);
  return { from: iso(start.y, start.m, start.d), to: iso(end.y, end.m, end.d) };
}

const MONTH_WORDS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

export function periodKeyWords(key: string): string {
  const month = /^(\d{4})-(\d{2})$/.exec(key);
  if (month) return `${MONTH_WORDS[Number(month[2]) - 1]} ${month[1]}`;
  const week = /^(\d{4})-W(\d{2})$/.exec(key);
  if (!week) return key;
  // The Monday of ISO week 1 is the Monday of the week holding 4 January.
  const jan4 = new Date(Date.UTC(Number(week[1]), 0, 4));
  const monday = new Date(jan4.getTime() - ((jan4.getUTCDay() || 7) - 1) * 86_400_000 + (Number(week[2]) - 1) * 7 * 86_400_000);
  return `the week of ${formatDate(monday, { timeZone: "UTC" })}`;
}

export const periodKeyLabel = (key: string): string => {
  const w = periodKeyWords(key);
  return w.charAt(0).toUpperCase() + w.slice(1);
};

export const WEEKDAY_WORDS =["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

export function whenWords(s: Schedule): string {
  const at = `at ${hh(s.hour)} (${s.timeZone})`;
  return s.frequency === "weekly" ? `every ${WEEKDAY_WORDS[s.weekday - 1]} ${at}` : `on the 1st of each month ${at}`;
}
