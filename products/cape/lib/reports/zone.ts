/**
 * A local day is a run of whole 15-minute UTC slots only when the zone's offset is a multiple of 15 minutes; any
 * other day is refused. A day's slot count comes from the tz database, never assumed 96. A week starts on Monday.
 */
import { zoneOffsetMs, zoneWallClock } from "@codefox/shared/time/zone.ts";

export const SLOT_MS = 15 * 60_000;
const DAY_MS = 86_400_000;
const MAX_RANGE_DAYS = 400;

export class ZoneRefused extends Error {
  readonly code = "zone_refused";
  constructor(readonly zone: string, readonly date: string, readonly reason: string) {
    super(`${zone} is refused as a reporting zone on ${date}: ${reason} (02 BK-1)`);
  }
}
export class RangeInvalid extends Error { readonly code = "range_invalid"; }

export function slotStart(at: Date | number): number {
  const t = typeof at === "number" ? at : at.getTime();
  return Math.floor(t / SLOT_MS) * SLOT_MS;
}

function wall(at: number, zone: string): { utc: number; date: number } {
  const utc = zoneWallClock(zone, at);
  return { utc, date: Math.floor(utc / DAY_MS) * DAY_MS };
}
const offsetAt = (at: number, zone: string) => zoneOffsetMs(zone, at);

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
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

export function localStamp(at: number, zone: string): string {
  const w = wall(at, zone), off = Math.round((w.utc - Math.floor(at / 1000) * 1000) / 60_000), a = Math.abs(off);
  return `${new Date(w.utc).toISOString().slice(0, 16)}${off < 0 ? "-" : "+"}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
}

/** The first instant of the local date in `zone`: midnight, or the jump where the zone skips it. */
export function localMidnight(date: string, zone: string): number {
  const d = parseDate(date);
  if (d === null) throw new RangeInvalid(`not a date: ${date}`);
  const candidates = [d - offsetAt(d - DAY_MS / 2, zone), d - offsetAt(d + DAY_MS / 2, zone)].sort((a, b) => a - b);
  return candidates.find(at => wall(at, zone).date === d) ?? candidates[1];
}

export interface ReportDay { date: string; start: number; end: number; slots: number }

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

export type RangeKind = "today" | "yesterday" | "week" | "last-week" | "month" | "custom";
export const RANGES: readonly RangeKind[] = ["today", "yesterday", "week", "last-week", "month", "custom"];
export interface ReportWindow { range: RangeKind; zone: string; from: string; to: string; start: number; end: number; slotCount: number; days: ReportDay[] }

/** One refused day refuses the window. `from` and `to` are inclusive. */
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
    else if (input.range === "yesterday") { from = addDays(today, -1); to = from; }
    else if (input.range === "month") {
      from = `${today.slice(0, 8)}01`;
      const next = new Date(parseDate(from)!); next.setUTCMonth(next.getUTCMonth() + 1);
      to = addDays(formatDate(next.getTime()), -1);
    } else {
      const isoDay = ((new Date(parseDate(today)!).getUTCDay() + 6) % 7) + 1;
      from = addDays(today, 1 - isoDay - (input.range === "last-week" ? 7 : 0)); to = addDays(from, 6);
    }
  }
  const days: ReportDay[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) days.push(reportingDay(date, zone));
  return { range: input.range, zone, from, to, start: days[0].start, end: days[days.length - 1].end,
    slotCount: days.reduce((n, d) => n + d.slots, 0), days };
}
