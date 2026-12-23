/**
 * Local times in a named zone. The offset that applies is the one at the answer, not at the first guess, so a day the
 * clocks change is answered right. A time a spring-forward day skips moves to the next real minute and says so; a
 * time a fall-back day repeats is its first.
 */

const MINUTE = 60_000;
const DAY = 86_400_000;
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

/** JavaScript would roll a short month into the next. */
export function isDay(day: unknown): day is string {
  if (typeof day !== "string" || !YMD.test(day) || day.startsWith("0000")) return false;
  const at = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === day;
}

export interface ZoneDate {
  year: number;
  month: number;
  day: number;
  /** ISO: 1 is Monday, 7 is Sunday. */
  weekday: number;
  hour: number;
  minute: number;
}

export function isZone(name: unknown): name is string {
  if (typeof name !== "string" || !name || name.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    if (!isZone(zone)) throw new RangeError(`Not a time zone: ${zone}`);
    f = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    formatters.set(zone, f);
  }
  return f;
}

/** In milliseconds. */
function offsetMs(zone: string, utcMs: number): number {
  const parts = formatterFor(zone).formatToParts(new Date(utcMs));
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const wall = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
  return wall - Math.floor(utcMs / 1000) * 1000;
}

export function zoneDate(instant: Date, zone: string): ZoneDate {
  const local = new Date(instant.getTime() + offsetMs(zone, instant.getTime()));
  return { year: local.getUTCFullYear(), month: local.getUTCMonth() + 1, day: local.getUTCDate(), weekday: local.getUTCDay() || 7, hour: local.getUTCHours(), minute: local.getUTCMinutes() };
}

/** A number that orders like time: minutes since 1970 on the wall. */
const wallMinutes = (zone: string, utcMs: number): number => Math.floor((utcMs + offsetMs(zone, utcMs)) / MINUTE);

/** `said` is null, or the sentence for a time that does not exist that day. */
export function wallTimeToUtc(day: string, time: string, zone: string): { at: Date; said: string | null } {
  const d = YMD.exec(day);
  const t = HHMM.exec(time);
  if (!d || !t) throw new RangeError(`Not a day and a time: ${day} ${time}`);
  const wall = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]));
  const wanted = Math.floor(wall / MINUTE);
  // The two offsets around the day: before and after any change. Each gives a candidate; the earlier that reads the
  // wanted wall time is the answer (a repeated hour's first).
  const offsets = [...new Set([offsetMs(zone, wall - DAY), offsetMs(zone, wall + DAY), offsetMs(zone, wall)])];
  const hits = offsets.map((o) => wall - o).filter((u) => wallMinutes(zone, u) === wanted).sort((a, b) => a - b);
  if (hits.length) return { at: new Date(hits[0]!), said: null };
  // The wanted minute was skipped: the first instant after the skip, found minute by minute between the candidates.
  let lo = Math.min(...offsets.map((o) => wall - o));
  let hi = Math.max(...offsets.map((o) => wall - o));
  while (hi - lo > MINUTE) {
    const mid = lo + Math.floor((hi - lo) / MINUTE / 2) * MINUTE;
    if (wallMinutes(zone, mid) >= wanted) hi = mid;
    else lo = mid;
  }
  const at = new Date(hi);
  const shown = zoneDate(at, zone);
  const hhmm = `${String(shown.hour).padStart(2, "0")}:${String(shown.minute).padStart(2, "0")}`;
  return { at, said: `${time} does not happen on ${day} in ${zone}: the clocks go forward, so it is ${hhmm}.` };
}

const ymd = (z: Pick<ZoneDate, "year" | "month" | "day">): string => `${z.year}-${String(z.month).padStart(2, "0")}-${String(z.day).padStart(2, "0")}`;
const plusDays = (z: Pick<ZoneDate, "year" | "month" | "day">, n: number) => {
  const d = new Date(Date.UTC(z.year, z.month - 1, z.day + n));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};

/** ISO, 1 Monday to 7 Sunday. */
export function localDay(at: Date, zone: string, shift = 0): string {
  return ymd(plusDays(zoneDate(at, zone), shift));
}

/** 1 to 28, so every month has it. */
export function nextWeekly(after: Date, weekday: number, time: string, zone: string): Date {
  if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) throw new RangeError(`Not a weekday: ${weekday}`);
  const today = zoneDate(after, zone);
  for (let n = 0; n <= 14; n++) {
    const day = plusDays(today, n);
    const dow = new Date(Date.UTC(day.year, day.month - 1, day.day)).getUTCDay() || 7;
    if (dow !== weekday) continue;
    const { at } = wallTimeToUtc(ymd(day), time, zone);
    if (at.getTime() > after.getTime()) return at;
  }
  throw new Error("unreachable: a weekday comes round within two weeks");
}

/** The next instant after `after` that is day `dayOfMonth` (1 to 28, so every month has it) at `time` in `zone`. */
export function nextMonthly(after: Date, dayOfMonth: number, time: string, zone: string): Date {
  if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 28) throw new RangeError(`A day of the month is 1 to 28: ${dayOfMonth}`);
  const today = zoneDate(after, zone);
  for (let m = 0; m <= 2; m++) {
    const first = new Date(Date.UTC(today.year, today.month - 1 + m, 1));
    const { at } = wallTimeToUtc(ymd({ year: first.getUTCFullYear(), month: first.getUTCMonth() + 1, day: dayOfMonth }), time, zone);
    if (at.getTime() > after.getTime()) return at;
  }
  throw new Error("unreachable: a day of the month comes round within two months");
}

/** 29 February falls on 28 February in a year without one. */
export function anniversary(date: string, year: number): string {
  const d = YMD.exec(date);
  if (!d) throw new RangeError(`Not a date: ${date}`);
  const month = Number(d[2]);
  let day = Number(d[3]);
  if (month === 2 && day === 29 && !(year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0))) day = 28;
  return ymd({ year, month, day });
}
