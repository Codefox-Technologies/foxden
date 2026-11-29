/**
 * Report time (`02` v4 §11.3), pure: no database, so the rules are unit-tested
 * as written and the client could use them too.
 *
 *  - BK-1: the base bucket is a 15-minute UTC slot. A local day is a run of
 *    whole slots only when the zone's offset is a multiple of 15 minutes; a day
 *    where it is not is refused, and the refusal names the date.
 *  - BK-2: a week starts on Monday, in the reporting zone.
 *  - BK-3: a day's slot count is derived from the tz database for that date —
 *    `(localMidnight(d + 1) − localMidnight(d)) ÷ 15 min` — never assumed: 96 in
 *    Johannesburg, 92 and 100 on London's change days, 94 and 98 where the
 *    change is 30 minutes.
 *
 * The reporting zone itself (the tenant calendar's) is read by
 * `reporting-zone.ts`. The calls list's own "today" (`app/calls/call-filters.ts`)
 * starts at the same instant; `zone.test.ts` pins the two together.
 */
export const SLOT_MS = 15 * 60_000;
const DAY_MS = 86_400_000;
/** Plan 02 P3: a custom range covers at most 400 days. */
export const MAX_RANGE_DAYS = 400;

/** BK-1: this zone cannot be a reporting zone on this date. */
export class ZoneRefused extends Error {
  readonly code = "zone_refused";
  constructor(readonly zone: string, readonly date: string, readonly reason: string) {
    super(`${zone} is refused as a reporting zone on ${date}: ${reason} (02 BK-1)`);
  }
}
/** The range asked for is not one Reports serves (bad date, reversed, longer than 400 days). */
export class RangeInvalid extends Error { readonly code = "range_invalid"; }

/** The UTC slot `at` falls in: `date_bin('15 minutes', at, '2000-01-01Z')`. */
export function slotStart(at: Date | number): number {
  const t = typeof at === "number" ? at : at.getTime();
  return Math.floor(t / SLOT_MS) * SLOT_MS;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit" });
    formatters.set(zone, f);
  }
  return f;
}
/** `zone`'s wall clock at `at`, read as if it were UTC (to the second), and its local date as a UTC midnight. */
function wall(at: number, zone: string): { utc: number; date: number } {
  const p: Record<string, string> = {};
  for (const part of formatter(zone).formatToParts(new Date(at))) p[part.type] = part.value;
  return { utc: Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second), date: Date.UTC(+p.year, +p.month - 1, +p.day) };
}
const offsetAt = (at: number, zone: string) => wall(at, zone).utc - Math.floor(at / 1000) * 1000;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** `YYYY-MM-DD` as the UTC midnight standing for it, or null when it is no real date (2026-02-30). */
function parseDate(date: string): number | null {
  const m = ISO_DATE.exec(date);
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  return new Date(t).toISOString().slice(0, 10) === date ? t : null;
}
const formatDate = (t: number) => new Date(t).toISOString().slice(0, 10);
export const addDays = (date: string, days: number) => formatDate(parseDate(date)! + days * DAY_MS);

/** The local date (`YYYY-MM-DD`) in `zone` at `at`. */
export function localDateOf(at: number, zone: string): string {
  return formatDate(wall(at, zone).date);
}

/** `at` on `zone`'s wall clock with its offset, to the minute — `2026-10-08T14:15+02:00` — so a spreadsheet reads the centre's hours (review 4a M6). */
export function localStamp(at: number, zone: string): string {
  const w = wall(at, zone), off = Math.round((w.utc - Math.floor(at / 1000) * 1000) / 60_000), a = Math.abs(off);
  return `${new Date(w.utc).toISOString().slice(0, 16)}${off < 0 ? "-" : "+"}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
}

/** The first instant of the local date in `zone` — midnight, or the jump where the zone skips it. */
export function localMidnight(date: string, zone: string): number {
  const d = parseDate(date);
  if (d === null) throw new RangeInvalid(`not a date: ${date}`);
  const candidates = [d - offsetAt(d - DAY_MS / 2, zone), d - offsetAt(d + DAY_MS / 2, zone)].sort((a, b) => a - b);
  return candidates.find(at => wall(at, zone).date === d) ?? candidates[1];
}

export interface ReportDay { date: string; start: number; end: number; slots: number }

/** One local day as UTC slots (BK-3), or `ZoneRefused` naming the date (BK-1). */
export function reportingDay(date: string, zone: string): ReportDay {
  let start: number, end: number;
  try {
    start = localMidnight(date, zone);
    end = localMidnight(addDays(date, 1), zone);
  } catch (error) {
    if (error instanceof RangeError) throw new ZoneRefused(zone, date, "not a time zone the tz database knows");
    throw error;
  }
  // A day that starts on a UTC quarter hour and lasts whole quarter hours is a run of UTC slots; any other is refused.
  if (start % SLOT_MS !== 0 || end % SLOT_MS !== 0)
    throw new ZoneRefused(zone, date, "its offset is not a multiple of 15 minutes, so its local quarter hours are not UTC slots");
  return { date, start, end, slots: (end - start) / SLOT_MS };
}

export type RangeKind = "today" | "week" | "custom";
export interface ReportWindow { range: RangeKind; zone: string; from: string; to: string; start: number; end: number; slotCount: number; days: ReportDay[] }

/**
 * The window a report covers, in local days of `zone`: today; this week,
 * Monday to Sunday (BK-2); or `from`…`to` inclusive, at most 400 days. Every
 * day in it is derived (BK-3), and one refused day refuses the window.
 */
export function reportWindow(input: { range: RangeKind; from?: string; to?: string }, now: number, zone: string): ReportWindow {
  let from: string, to: string;
  if (input.range === "custom") {
    if (!input.from || !input.to) throw new RangeInvalid("a custom range needs from and to");
    const a = parseDate(input.from), b = parseDate(input.to);
    if (a === null || b === null) throw new RangeInvalid("from and to must be real dates, YYYY-MM-DD");
    if (b < a) throw new RangeInvalid("to is before from");
    if ((b - a) / DAY_MS + 1 > MAX_RANGE_DAYS) throw new RangeInvalid(`a custom range covers at most ${MAX_RANGE_DAYS} days`);
    from = input.from; to = input.to;
  } else {
    let today: string;
    try { today = localDateOf(now, zone); } catch (error) {
      if (error instanceof RangeError) throw new ZoneRefused(zone, new Date(now).toISOString().slice(0, 10), "not a time zone the tz database knows");
      throw error;
    }
    if (input.range === "today") { from = today; to = today; }
    else {
      const isoDay = ((new Date(parseDate(today)!).getUTCDay() + 6) % 7) + 1; // Monday 1 … Sunday 7
      from = addDays(today, 1 - isoDay); to = addDays(from, 6);
    }
  }
  const days: ReportDay[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) days.push(reportingDay(date, zone));
  return { range: input.range, zone, from, to, start: days[0].start, end: days[days.length - 1].end,
    slotCount: days.reduce((n, d) => n + d.slots, 0), days };
}
