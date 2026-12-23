import { zonedInstant, zonedParts } from "@codefox/shared/calendar/business-time.ts";

/**
 * Five-field cron in the workspace timezone (names allowed; 7 is Sunday too). When both day fields are
 * restricted a day matches either (Vixie cron). A time a spring-forward skips fires shifted forward by the
 * gap; a wall time an autumn fall-back repeats fires once.
 */
export interface Cron {
  minutes: Set<number>; hours: Set<number>; dom: Set<number>; months: Set<number>; dow: Set<number>;
  domAny: boolean; dowAny: boolean;
}

export class CronError extends Error {}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const DOWS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

function field(text: string, lo: number, hi: number, names?: string[], nameBase = 0): Set<number> {
  const out = new Set<number>();
  const num = (s: string): number => {
    const i = names?.indexOf(s.toUpperCase()) ?? -1;
    const n = i >= 0 ? i + nameBase : /^\d+$/.test(s) ? Number(s) : NaN;
    if (!Number.isInteger(n) || n < lo || n > hi) throw new CronError(`"${s}" out of range ${lo}-${hi}`);
    return n;
  };
  for (const part of text.split(",")) {
    const [range, stepS] = part.split("/");
    if (!range) throw new CronError(`bad field "${text}"`);
    const step = stepS === undefined ? 1 : /^\d+$/.test(stepS) && Number(stepS) > 0 ? Number(stepS) : NaN;
    if (Number.isNaN(step)) throw new CronError(`bad step in "${part}"`);
    let a: number, b: number;
    if (range === "*") { a = lo; b = hi; }
    else if (range.includes("-")) { const [x, y] = range.split("-"); a = num(x!); b = num(y!); if (a > b) throw new CronError(`bad range "${range}"`); }
    else { a = num(range); b = stepS === undefined ? a : hi; }
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out;
}

export function parseCron(expr: string): Cron {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) throw new CronError("cron needs five fields: minute hour day month weekday");
  const dow = field(f[4]!, 0, 7, DOWS);
  if (dow.has(7)) { dow.delete(7); dow.add(0); }
  return {
    minutes: field(f[0]!, 0, 59), hours: field(f[1]!, 0, 23), dom: field(f[2]!, 1, 31),
    months: field(f[3]!, 1, 12, MONTHS, 1), dow,
    domAny: f[2] === "*", dowAny: f[4] === "*",
  };
}

const sorted = (s: Set<number>) => [...s].sort((a, b) => a - b);
const MAX_DAYS = 366 * 5;

/** The first fire strictly after `after`, or null if none within five years. */
export function nextCronAfter(c: Cron, after: Date, zone: string): Date | null {
  const base = zonedParts(after, zone);
  const hours = sorted(c.hours), minutes = sorted(c.minutes);
  for (let i = 0; i <= MAX_DAYS; i++) {
    const t = new Date(Date.UTC(base.year, base.month, base.day + i));
    const y = t.getUTCFullYear(), m = t.getUTCMonth(), d = t.getUTCDate(), wd = t.getUTCDay();
    if (!c.months.has(m + 1)) continue;
    const domOk = c.dom.has(d), dowOk = c.dow.has(wd);
    const dayOk = c.domAny && c.dowAny ? true : c.domAny ? dowOk : c.dowAny ? domOk : domOk || dowOk;
    if (!dayOk) continue;
    for (const h of hours) {
      if (i === 0 && h < base.hour - 1) continue; // Can't be after `after` (±1 h for a DST day)
      for (const mi of minutes) {
        const at = zonedInstant(y, m, d, h, zone, mi);
        if (at.getTime() > after.getTime()) return at;
      }
    }
  }
  return null;
}

/**
 * A worker that was down fires a missed schedule once, not once per miss. Searched in widening windows
 * back from `to`, so a long outage costs one window.
 */
export function lastCronFireIn(c: Cron, from: Date, to: Date, zone: string): Date | null {
  const DAY = 86_400_000;
  for (const span of [DAY, 8 * DAY, 64 * DAY, 400 * DAY, 6 * 366 * DAY]) {
    const start = new Date(Math.max(from.getTime(), to.getTime() - span));
    let last: Date | null = null;
    for (let cur = start, n = 0; n < 50_000; n++) {
      const next = nextCronAfter(c, cur, zone);
      if (!next || next.getTime() > to.getTime()) break;
      last = cur = next;
    }
    if (last || start.getTime() === from.getTime()) return last;
  }
  return null;
}
