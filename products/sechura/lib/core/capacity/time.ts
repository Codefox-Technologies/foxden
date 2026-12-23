/**
 * Client-safe. A day is `YYYY-MM-DD`; day arithmetic is done at UTC midnight so it never trips over a DST
 * change. Instants are epoch milliseconds.
 */
export type Day = string;

const DAY_MS = 86_400_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const isDay = (v: unknown): v is Day =>
  typeof v === "string" && DAY_RE.test(v) && !Number.isNaN(dayMs(v)) && dayOf(dayMs(v)) === v;

export const dayMs = (d: Day): number => Date.parse(`${d}T00:00:00Z`);
export const dayOf = (ms: number): Day => new Date(ms).toISOString().slice(0, 10);
export const addDays = (d: Day, n: number): Day => dayOf(dayMs(d) + n * DAY_MS);
/** Whole days from a to b (b − a). */
export const diffDays = (a: Day, b: Day): number => Math.round((dayMs(b) - dayMs(a)) / DAY_MS);

/** Every day from `from` to `to`, both included (empty when to < from). */
export function daysBetween(from: Day, to: Day): Day[] {
  const out: Day[] = [];
  for (let t = dayMs(from), end = dayMs(to); t <= end; t += DAY_MS) out.push(dayOf(t));
  return out;
}

/** Monday = 0 … Sunday = 6. */
export const weekdayOf = (d: Day): number => (new Date(dayMs(d)).getUTCDay() + 6) % 7;

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

export function zonedParts(ms: number, tz: string): { day: Day; hour: number; minute: number } {
  const p = Object.fromEntries(fmt(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
}

function offsetMs(ms: number, tz: string): number {
  const p = Object.fromEntries(fmt(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** The instant a wall-clock time in `tz` names (in a DST gap, the later reading). */
export function zonedToInstant(day: Day, hour: number, minute: number, tz: string): number {
  const guess = dayMs(day) + hour * 3_600_000 + minute * 60_000;
  const first = guess - offsetMs(guess, tz);
  const second = guess - offsetMs(first, tz);
  return second;
}

/** Local midnight of `day` in `tz`. */
export const zonedMidnight = (day: Day, tz: string): number => zonedToInstant(day, 0, 0, tz);
