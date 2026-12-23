/**
 * Client-safe and pure: the server and the timeline both use it, so both count the same days. Every
 * working day has an ordinal; a non-working day sits between two. A task from `start` to `end` (inclusive)
 * covers startIndex(start)..endIndex(end). Each index is O(log holidays), with no table of days.
 */

/** Weekdays, index = Date#getUTCDay (0 Sunday). Monday to Friday when nothing else is known. */
export type WorkWeek = readonly boolean[];
export const MONDAY_TO_FRIDAY: WorkWeek = [false, true, true, true, true, true, false];

const DAY_MS = 86_400_000;
// A Sunday, so a day number's weekday is (n mod 7).
const EPOCH = Date.UTC(2000, 0, 2);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const isDay = (v: unknown): v is string => typeof v === "string" && DAY.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
/** Days since the epoch (negative before it). */
export const dayNumber = (day: string): number => Math.round((Date.parse(`${day}T00:00:00Z`) - EPOCH) / DAY_MS);
export const dayOf = (n: number): string => new Date(EPOCH + n * DAY_MS).toISOString().slice(0, 10);
const mod7 = (n: number) => ((n % 7) + 7) % 7;

export class Workdays {
  readonly week: WorkWeek;
  /** Holidays that fall on a working weekday, as sorted day numbers (the others change nothing). */
  private readonly off: number[];
  private readonly perWeek: number;
  /** prefix[r]: working weekdays among the first r days of a week (Sunday first). */
  private readonly prefix: number[];

  constructor(week: WorkWeek = MONDAY_TO_FRIDAY, holidays: Iterable<string> = []) {
    // A week with no working day would make every index the same: count Monday to Friday instead.
    this.week = week.length === 7 && week.some(Boolean) ? [...week] : [...MONDAY_TO_FRIDAY];
    this.perWeek = this.week.filter(Boolean).length;
    this.prefix = [0];
    for (let i = 0; i < 7; i++) this.prefix.push(this.prefix[i]! + (this.week[i] ? 1 : 0));
    const off = new Set<number>();
    for (const h of holidays) if (isDay(h)) { const n = dayNumber(h); if (this.week[mod7(n)]) off.add(n); }
    this.off = [...off].sort((a, b) => a - b);
  }

  /** Holidays on working weekdays before day number n. */
  private offBefore(n: number): number {
    let lo = 0, hi = this.off.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (this.off[m]! < n) lo = m + 1; else hi = m; }
    return lo;
  }
  private count(n: number): number {
    const q = Math.floor(n / 7);
    return q * this.perWeek + this.prefix[n - q * 7]! - this.offBefore(n);
  }

  isWorkday(day: string): boolean {
    const n = dayNumber(day);
    return !!this.week[mod7(n)] && this.count(n + 1) > this.count(n);
  }
  /** The index of the first working day on or after `day`. */
  startIndex(day: string): number { return this.count(dayNumber(day)); }
  /** The index of the last working day on or before `day`. */
  endIndex(day: string): number { return this.count(dayNumber(day) + 1) - 1; }
  dayAt(index: number): string {
    // The working day with index i is the first day n with count(n + 1) > i: search around an estimate.
    let lo = Math.floor((index / this.perWeek) * 7) - 14, hi = lo + 28;
    for (let step = 28; this.count(lo + 1) > index; step *= 2) lo -= step;
    for (let step = 28; this.count(hi + 1) <= index; step *= 2) hi += step;
    while (lo < hi) { const m = Math.floor((lo + hi) / 2); if (this.count(m + 1) > index) hi = m; else lo = m + 1; }
    return dayOf(lo);
  }
  /** From the working day it starts on; 0 snaps it forward to a working day. */
  shift(day: string, n: number): string { return this.dayAt(this.startIndex(day) + n); }
  /** shift(a, between(a, b)) is b when both are working days. */
  between(a: string, b: string): number { return this.startIndex(b) - this.startIndex(a); }
  /** Working days a span of days covers (inclusive), at least 0. */
  length(start: string, end: string): number { return Math.max(0, this.endIndex(end) - this.startIndex(start) + 1); }
}

/** For the span the timeline shows. */
export interface WorkdaysData { week: boolean[]; holidays: string[] }
