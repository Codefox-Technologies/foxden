/**
 * A time zone's wall clock at an instant, and back. Dependency-free: a CommonJS build takes it. Every function
 * throws a RangeError for an unknown zone or an invalid instant; check first with `isTimeZone`, which never
 * throws.
 */

// Building a formatter costs far more than using one, and a page of slots asks thousands of times.
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(zone, f);
  }
  return f;
}

/** `zone`'s wall clock at `at`, written as if it were UTC, to the whole second. */
export function zoneWallClock(zone: string, at: number): number {
  const parts = formatterFor(zone).formatToParts(new Date(at));
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
}

/** How far `zone`'s wall clock is ahead of UTC at `at`, in milliseconds (positive east). */
export function zoneOffsetMs(zone: string, at: number): number {
  // Compare whole seconds: the formatter has no milliseconds to give back.
  return zoneWallClock(zone, at) - Math.floor(at / 1000) * 1000;
}

/**
 * `wall` is the wall time as if it were UTC (`Date.UTC(...)`). Two passes, because the offset that applies is the
 * one at the answer: a time the clocks skip lands on the far side of the jump, and a repeated one on one of the
 * two.
 */
export function zoneWallToUtc(zone: string, wall: number): number {
  const guess = wall - zoneOffsetMs(zone, wall);
  return wall - zoneOffsetMs(zone, guess);
}

/** Whether `zone` is an IANA time zone this runtime knows: Intl's own answer, never a list kept here. */
export function isTimeZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone || zone.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}
