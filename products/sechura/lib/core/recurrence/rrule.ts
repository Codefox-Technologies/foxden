import { zonedInstant, zonedParts } from "@codefox/shared/calendar/business-time.ts";

/**
 * An RFC 5545 RRULE subset:
 * FREQ: DAILY, WEEKLY, MONTHLY, YEARLY
 * INTERVAL: 1 to 1000
 * BYDAY: MO…SU; with an ordinal (1MO, -1FR) in MONTHLY, and in YEARLY with BYMONTH
 * BYMONTHDAY: 1…31 or -1…-31 (MONTHLY, YEARLY)
 * BYMONTH: 1…12
 * COUNT, UNTIL (UTC, `YYYYMMDDTHHMMSSZ`)
 * Anything else is refused, never ignored.
 * Expansion is on the wall clock of the rule's timezone, so 09:00 stays 09:00 across DST; a time a
 * spring-forward skips moves forward by the gap. Invalid dates are skipped. DTSTART itself is an
 * occurrence only if it matches the rule.
 */
export type Freq = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
export interface ByDay { wd: number; n?: number }
export interface RRule {
  freq: Freq;
  interval: number;
  byDay?: ByDay[];
  byMonthDay?: number[];
  byMonth?: number[];
  count?: number;
  until?: Date;
}

const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

export class RRuleError extends Error {}

export function parseRRule(text: string): RRule {
  const body = text.trim().replace(/^RRULE:/i, "");
  if (!body || body.length > 500) throw new RRuleError("empty or oversized rule");
  const parts = new Map<string, string>();
  for (const p of body.split(";")) {
    const [k, v, ...rest] = p.split("=");
    if (!k || v === undefined || rest.length) throw new RRuleError(`bad part "${p}"`);
    const key = k.toUpperCase();
    if (parts.has(key)) throw new RRuleError(`${key} given twice`);
    parts.set(key, v.toUpperCase());
  }
  const allowed = new Set(["FREQ", "INTERVAL", "BYDAY", "BYMONTHDAY", "BYMONTH", "COUNT", "UNTIL", "WKST"]);
  for (const k of parts.keys()) if (!allowed.has(k)) throw new RRuleError(`${k} isn't supported`);
  const freq = parts.get("FREQ");
  if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY" && freq !== "YEARLY") throw new RRuleError("FREQ must be DAILY, WEEKLY, MONTHLY or YEARLY");
  if (parts.has("WKST") && parts.get("WKST") !== "MO") throw new RRuleError("only WKST=MO is supported");
  const int = (s: string, lo: number, hi: number, what: string) => {
    if (!/^[+-]?\d+$/.test(s)) throw new RRuleError(`${what} must be a whole number`);
    const n = Number(s);
    if (n < lo || n > hi || n === 0) throw new RRuleError(`${what} out of range`);
    return n;
  };
  const rule: RRule = { freq, interval: parts.has("INTERVAL") ? int(parts.get("INTERVAL")!, 1, 1000, "INTERVAL") : 1 };
  if (parts.has("BYDAY")) {
    rule.byDay = parts.get("BYDAY")!.split(",").map((d) => {
      const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(d);
      if (!m) throw new RRuleError(`bad BYDAY "${d}"`);
      const wd = DAYS.indexOf(m[2]!);
      if (!m[1]) return { wd };
      const n = int(m[1], -5, 5, "BYDAY ordinal");
      if (freq !== "MONTHLY" && freq !== "YEARLY") throw new RRuleError("BYDAY ordinals need FREQ=MONTHLY or YEARLY");
      return { wd, n };
    });
    if (freq === "YEARLY" && !parts.has("BYMONTH")) throw new RRuleError("YEARLY with BYDAY needs BYMONTH");
  }
  if (parts.has("BYMONTHDAY")) {
    if (freq === "WEEKLY") throw new RRuleError("BYMONTHDAY doesn't apply to WEEKLY");
    rule.byMonthDay = parts.get("BYMONTHDAY")!.split(",").map((d) => int(d, -31, 31, "BYMONTHDAY"));
  }
  if (parts.has("BYMONTH")) rule.byMonth = [...new Set(parts.get("BYMONTH")!.split(",").map((d) => int(d, 1, 12, "BYMONTH")))];
  if (parts.has("COUNT")) rule.count = int(parts.get("COUNT")!, 1, 10_000, "COUNT");
  if (parts.has("UNTIL")) {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z)?$/.exec(parts.get("UNTIL")!);
    if (!m) throw new RRuleError("UNTIL must be YYYYMMDD or YYYYMMDDTHHMMSSZ");
    rule.until = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, m[4] ? +m[4] : 23, m[5] ? +m[5] : 59, m[6] ? +m[6] : 59));
  }
  if (rule.count && rule.until) throw new RRuleError("COUNT and UNTIL can't both be given");
  return rule;
}

/** Canonical text, stable for storage and comparison. */
export function formatRRule(r: RRule): string {
  const out = [`FREQ=${r.freq}`];
  if (r.interval !== 1) out.push(`INTERVAL=${r.interval}`);
  if (r.byDay?.length) out.push(`BYDAY=${r.byDay.map((d) => `${d.n ?? ""}${DAYS[d.wd]}`).join(",")}`);
  if (r.byMonthDay?.length) out.push(`BYMONTHDAY=${r.byMonthDay.join(",")}`);
  if (r.byMonth?.length) out.push(`BYMONTH=${r.byMonth.join(",")}`);
  if (r.count) out.push(`COUNT=${r.count}`);
  if (r.until) out.push(`UNTIL=${r.until.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`);
  return out.join(";");
}

const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
const weekdayOf = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d)).getUTCDay();

/** Candidate days (1-based) of month m (0-based) for MONTHLY/YEARLY expansion. */
function monthDays(r: RRule, y: number, m: number, defaultDay: number): number[] {
  const len = daysIn(y, m);
  let days: number[];
  if (r.byMonthDay?.length) {
    days = r.byMonthDay.map((d) => (d > 0 ? d : len + d + 1)).filter((d) => d >= 1 && d <= len);
  } else if (r.byDay?.length) {
    days = [];
    for (let d = 1; d <= len; d++) days.push(d);
  } else {
    days = defaultDay <= len ? [defaultDay] : [];
  }
  if (r.byDay?.length) {
    days = days.filter((d) => r.byDay!.some((b) => {
      if (weekdayOf(y, m, d) !== b.wd) return false;
      if (b.n === undefined) return true;
      const nth = b.n > 0 ? Math.floor((d - 1) / 7) + 1 : -(Math.floor((len - d) / 7) + 1);
      return nth === b.n;
    }));
  }
  return [...new Set(days)].sort((a, b) => a - b);
}

/** A rule that never matches (BYMONTHDAY=31;BYMONTH=2) ends rather than spins. */
const MAX_PERIODS = 50_000;

/** COUNT counts from DTSTART, including occurrences skipped by `after`. */
export function occurrences(r: RRule, dtstart: Date, zone: string, opts: { after?: Date; limit: number; until?: Date }): Date[] {
  const s = zonedParts(dtstart, zone);
  const out: Date[] = [];
  let produced = 0;
  const afterT = opts.after?.getTime() ?? -Infinity;
  const untilT = Math.min(r.until?.getTime() ?? Infinity, opts.until?.getTime() ?? Infinity);
  const weekStartOffset = (s.weekday + 6) % 7; // Days since Monday
  // Without COUNT nothing before `after` matters: start a period short of it.
  let k0 = 0;
  if (!r.count && opts.after && afterT > dtstart.getTime()) {
    const a = zonedParts(opts.after, zone);
    const days = Math.floor((Date.UTC(a.year, a.month, a.day) - Date.UTC(s.year, s.month, s.day)) / 86_400_000);
    const periods = r.freq === "DAILY" ? days : r.freq === "WEEKLY" ? Math.floor(days / 7)
      : r.freq === "MONTHLY" ? (a.year - s.year) * 12 + (a.month - s.month) : a.year - s.year;
    k0 = Math.max(0, Math.floor(periods / r.interval) - 1);
  }
  for (let k = k0; k < k0 + MAX_PERIODS; k++) {
    const step = k * r.interval;
    const cands: Array<[number, number, number]> = [];
    if (r.freq === "DAILY") {
      const t = new Date(Date.UTC(s.year, s.month, s.day + step));
      cands.push([t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()]);
    } else if (r.freq === "WEEKLY") {
      const wds = r.byDay?.length ? r.byDay.map((b) => b.wd) : [s.weekday];
      for (const wd of [...new Set(wds)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))) {
        const t = new Date(Date.UTC(s.year, s.month, s.day - weekStartOffset + 7 * step + ((wd + 6) % 7)));
        cands.push([t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()]);
      }
    } else if (r.freq === "MONTHLY") {
      const t = new Date(Date.UTC(s.year, s.month + step, 1));
      const y = t.getUTCFullYear(), m = t.getUTCMonth();
      for (const d of monthDays(r, y, m, s.day)) cands.push([y, m, d]);
    } else {
      const y = s.year + step;
      for (const m1 of r.byMonth?.length ? [...r.byMonth].sort((a, b) => a - b) : [s.month + 1]) {
        for (const d of monthDays(r, y, m1 - 1, s.day)) cands.push([y, m1 - 1, d]);
      }
    }
    for (const [y, m, d] of cands) {
      if (r.byMonth?.length && !r.byMonth.includes(m + 1)) continue;
      if (r.freq === "DAILY" && r.byDay?.length && !r.byDay.some((b) => b.wd === weekdayOf(y, m, d))) continue;
      if (r.freq === "DAILY" && r.byMonthDay?.length && !r.byMonthDay.some((x) => (x > 0 ? x : daysIn(y, m) + x + 1) === d)) continue;
      const at = zonedInstant(y, m, d, s.hour, zone, s.minute);
      if (at.getTime() < dtstart.getTime()) continue;
      if (at.getTime() > untilT) return out;
      produced++;
      if (at.getTime() > afterT) {
        out.push(at);
        if (out.length >= opts.limit) return out;
      }
      if (r.count && produced >= r.count) return out;
    }
  }
  return out;
}

/** Null when the rule is exhausted. */
export function nextOccurrence(r: RRule, dtstart: Date, zone: string, after: Date): Date | null {
  return occurrences(r, dtstart, zone, { after, limit: 1 })[0] ?? null;
}
