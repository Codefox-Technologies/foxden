import { and, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { calendarDays, calendars, publicHolidays, type DayInterval, type WeeklyInterval } from "@/lib/db/schema/calendar";

/**
 * Business hours (`02` v4 §4.8, CH-1; `00` §2.4).
 *
 * One calendar per tenant at M1. A date is decided by, in order:
 *  1. a dated day on the calendar (`closed` — an ad-hoc declared closed day or
 *     an exception; `open` — open all local day; `hours` — that day's intervals);
 *  2. a public holiday in the calendar's set, **or its observance**: with the
 *     `sunday-to-monday` rule a holiday gazetted on a Sunday closes the Monday
 *     (Public Holidays Act 36 of 1994, s 2(1)). The Sunday itself stays a
 *     holiday too;
 *  3. the weekly intervals, each `[open, close)` in local time — so a 17:00
 *     close means 17:00:00.000 is closed.
 *
 * Evaluation is pure over the loaded rows (`evaluateCalendar`) so the rules are
 * unit-tested without a database; the caller supplies the instant, which the
 * engine samples from the database clock inside its decision.
 */
export interface CalendarSpec {
  id: string;
  timeZone: string;
  weekly: WeeklyInterval[];
  holidayRule: string;
  /** Dated days keyed by local date `YYYY-MM-DD`. */
  days: Map<string, { kind: string; intervals: DayInterval[] | null; reason: string | null }>;
  /** Gazetted holidays keyed by local date. */
  holidays: Map<string, string>;
}
export type CalendarVerdict = {
  open: boolean;
  basis: "declared-closed" | "declared-open" | "declared-hours" | "holiday" | "holiday-observed" | "weekly";
  localDate: string; localTime: string; calendarId: string; detail: string | null;
};

interface LocalParts { date: string; isoDay: number; msOfDay: number; time: string }
export function localParts(at: Date, timeZone: string): LocalParts {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short" }).formatToParts(at).map(p => [p.type, p.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const isoDay = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(parts.weekday) + 1;
  if (isoDay < 1) throw new Error("calendar_weekday_unparsed");
  const h = Number(parts.hour), m = Number(parts.minute), s = Number(parts.second);
  return { date, isoDay, msOfDay: ((h * 60 + m) * 60 + s) * 1000 + at.getUTCMilliseconds(), time: `${parts.hour}:${parts.minute}:${parts.second}` };
}

function hhmm(value: string): number {
  const m = /^([01]\d|2[0-4]):([0-5]\d)$/.exec(value);
  if (!m || (m[1] === "24" && m[2] !== "00")) throw new Error("calendar_interval_invalid");
  return (Number(m[1]) * 60 + Number(m[2])) * 60_000;
}
function within(intervals: DayInterval[], msOfDay: number): boolean {
  return intervals.some(i => hhmm(i.open) <= msOfDay && msOfDay < hhmm(i.close));
}
function previousDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) - 86_400_000).toISOString().slice(0, 10);
}

export function evaluateCalendar(spec: CalendarSpec, at: Date): CalendarVerdict {
  const local = localParts(at, spec.timeZone);
  const base = { localDate: local.date, localTime: local.time, calendarId: spec.id };
  const day = spec.days.get(local.date);
  if (day?.kind === "closed") return { ...base, open: false, basis: "declared-closed", detail: day.reason };
  if (day?.kind === "open") return { ...base, open: true, basis: "declared-open", detail: day.reason };
  if (day?.kind === "hours") return { ...base, open: within(day.intervals ?? [], local.msOfDay), basis: "declared-hours", detail: day.reason };
  const holiday = spec.holidays.get(local.date);
  if (holiday) return { ...base, open: false, basis: "holiday", detail: holiday };
  if (spec.holidayRule === "sunday-to-monday" && local.isoDay === 1) {
    const sunday = spec.holidays.get(previousDate(local.date));
    if (sunday) return { ...base, open: false, basis: "holiday-observed", detail: sunday };
  }
  return { ...base, open: within(spec.weekly.filter(w => w.day === local.isoDay), local.msOfDay), basis: "weekly", detail: null };
}

/** The tenant's calendar, or null: a tenant without one is always open (pre-M1 behaviour). */
export async function loadCalendar(q: DbOrTx, tenantId: string, at: Date): Promise<CalendarSpec | null> {
  const [cal] = await q.select().from(calendars).where(eq(calendars.tenantId, tenantId));
  if (!cal) return null;
  // Only the dates the verdict can depend on: today and yesterday (for the
  // Sunday rule), in the calendar's zone.
  const today = localParts(at, cal.timeZone).date, yesterday = previousDate(today);
  const days = await q.select().from(calendarDays).where(and(eq(calendarDays.calendarId, cal.id), inArray(calendarDays.date, [today, yesterday])));
  const holidays = cal.holidaySet ? await q.select().from(publicHolidays)
    .where(and(eq(publicHolidays.holidaySet, cal.holidaySet), inArray(publicHolidays.date, [today, yesterday]))) : [];
  return { id: cal.id, timeZone: cal.timeZone, weekly: cal.weekly, holidayRule: cal.holidayRule,
    days: new Map(days.map(d => [d.date, { kind: d.kind, intervals: d.intervals, reason: d.reason }])),
    holidays: new Map(holidays.map(h => [h.date, h.name])) };
}
