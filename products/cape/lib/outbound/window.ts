import { evaluateCalendar, localParts, type CalendarSpec, type CalendarVerdict } from "@/lib/routing/calendar";
import { COUNTRY_ZONES } from "./callbacks";

/**
 * The SA marketing-hours profile a `sales` call must be inside (plan 03 P3; `01` §6.2): CPA s12 and the prohibited
 * times in the 2011 CPA Regulations — Monday to Friday 08:00–20:00, Saturday 09:00–13:00, never on a Sunday or a
 * public holiday (a Sunday holiday also closes the Monday, Public Holidays Act s 2(1)) — plus the spec's own rule that
 * the window applies to the END of a call too: **no new call in the last 5 minutes before it closes**.
 *
 * It is `evaluateCalendar` over a fixed spec, so the line's calendar and this profile share one reading of time zones,
 * holidays and half-open intervals. Read-only: Settings → Calling shows it, nothing edits it. The holidays are the
 * gazetted `za` set (0007); a year with none loaded is refused (`holidaysKnown`), never read as "no holidays".
 * Review I3: a day the line's own calendar declares closed (Settings → Hours — an election day proclaimed under the
 * Public Holidays Act s 2A, a load-shedding closure) closes this profile too. Only `closed` days are read: the line's
 * calendar can tighten the sales window, never widen it.
 *
 * `requested-time` evidence (the callee asked to be called then — plan 03 P5's callbacks) is the regulation's
 * "unless the consumer has asked or agreed otherwise"; the admission skips this window for it.
 */
export const SA_SALES_PROFILE = {
  id: "za-cpa-2011",
  timeZone: "Africa/Johannesburg",
  holidaySet: "za",
  weekly: [
    ...[1, 2, 3, 4, 5].map(day => ({ day, open: "08:00", close: "20:00" })),
    { day: 6, open: "09:00", close: "13:00" },
  ],
  holidayRule: "sunday-to-monday",
  /** No new call this close to the window's end. */
  lastCallMinutes: 5,
} as const;

export type SalesWindowVerdict = Omit<CalendarVerdict, "basis"> & {
  profile: typeof SA_SALES_PROFILE.id;
  basis: CalendarVerdict["basis"] | "last-minutes" | "holidays-unknown";
};

/** The spec `evaluateCalendar` reads, with the holidays the caller loaded and the line's declared closed days (local date → name / reason). */
export function salesSpec(holidays: ReadonlyMap<string, string>, closedDays: ReadonlyMap<string, string | null> = new Map()): CalendarSpec {
  return { id: SA_SALES_PROFILE.id, timeZone: SA_SALES_PROFILE.timeZone, weekly: SA_SALES_PROFILE.weekly.map(w => ({ ...w })),
    holidayRule: SA_SALES_PROFILE.holidayRule, holidays: new Map(holidays),
    days: new Map([...closedDays].map(([date, reason]) => [date, { kind: "closed", intervals: null, reason }])) };
}

/**
 * Whether a sales call may START at `at`. `holidaysKnown` is false when the year `at` falls in has no gazetted
 * holidays loaded: the profile then refuses rather than call on a holiday it cannot see.
 */
export function salesWindow(at: Date, holidays: ReadonlyMap<string, string>, holidaysKnown: boolean,
  closedDays: ReadonlyMap<string, string | null> = new Map()): SalesWindowVerdict {
  const spec = salesSpec(holidays, closedDays);
  const now = evaluateCalendar(spec, at);
  const base = { ...now, profile: SA_SALES_PROFILE.id } as const;
  if (!holidaysKnown) return { ...base, open: false, basis: "holidays-unknown", detail: `no ${localParts(at, spec.timeZone).date.slice(0, 4)} holidays loaded` };
  if (!now.open) return base;
  // Every interval is one block, so "open now and still open 5 minutes on" is "not in the last 5 minutes".
  const later = evaluateCalendar(spec, new Date(at.getTime() + SA_SALES_PROFILE.lastCallMinutes * 60_000));
  if (!later.open) return { ...base, open: false, basis: "last-minutes", detail: `closes at ${closeOf(spec, at)}` };
  return base;
}

function closeOf(spec: CalendarSpec, at: Date): string {
  const day = localParts(at, spec.timeZone).isoDay;
  return spec.weekly.find(w => w.day === day)?.close ?? "";
}

/** The local dates whose holidays the verdict can depend on: the day itself and the day before (the Sunday rule). */
export function salesHolidayDates(at: Date): { today: string; yesterday: string; year: number } {
  const today = localParts(at, SA_SALES_PROFILE.timeZone).date;
  const [y, m, d] = today.split("-").map(Number);
  const yesterday = new Date(Date.UTC(y, m - 1, d) - 86_400_000).toISOString().slice(0, 10);
  return { today, yesterday, year: y };
}

/**
 * Review F4 M5: a call to a number abroad is timed in the callee's own day too — the line's hours are the centre's, and
 * the SA profile is South Africa's. The SA-equivalent window (Monday to Friday 08:00–20:00, Saturday 09:00–13:00, never
 * Sunday) in the callee's zone; a country of several zones must be inside it in every one. A country whose zone Cape
 * does not know is never inside it (refused, the safe direction). Their public holidays are not known: not checked.
 */
const MULTI_ZONES: Record<string, string[]> = {
  US: ["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu"],
  CA: ["America/St_Johns", "America/Halifax", "America/Toronto", "America/Winnipeg", "America/Edmonton", "America/Vancouver"],
  AU: ["Australia/Sydney", "Australia/Adelaide", "Australia/Brisbane", "Australia/Darwin", "Australia/Perth"],
};
/** The callee's zones for the window, or null for a South African number on a South African install (the line's hours and
 *  the SA profile time it). On an install whose home country is not ZA, a South African number is timed in its own day too. */
export function calleeZones(country: string | null, homeCountry = "ZA"): string[] | null {
  if (!country || (country === "ZA" && homeCountry === "ZA")) return null;
  const one = COUNTRY_ZONES[country];
  return one ? [one] : MULTI_ZONES[country] ?? [];
}
export function calleeLocalOpen(at: Date, zones: readonly string[]): boolean {
  if (!zones.length) return false;
  return zones.every(zone => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", weekday: "short", hour: "2-digit", minute: "2-digit" })
      .formatToParts(at).map(x => [x.type, x.value]));
    const day = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(p.weekday) + 1, hm = `${p.hour}:${p.minute}`;
    return SA_SALES_PROFILE.weekly.some(w => w.day === day && hm >= w.open && hm < w.close);
  });
}
