/**
 * Not in `config/env.ts`: `components/ui.tsx` runs in the browser too, and that would drag zod into the
 * bundle.
 */

/** UTC until somebody picks, never one country's clock. */
export const FALLBACK_TIME_ZONE = "UTC";

/** The fallback first: `Intl.supportedValuesOf` lists no "UTC". */
export function pickerZones(supported: readonly string[]): string[] {
  return supported.includes(FALLBACK_TIME_ZONE) ? [...supported] : [FALLBACK_TIME_ZONE, ...supported];
}

// One value per server process, set by every settings read and before the first request or job.
const STORED_ZONE = Symbol.for("fennec.storedTimeZone");
const stored = globalThis as { [STORED_ZONE]?: string };

export function rememberStoredTimeZone(name: string | undefined): void {
  stored[STORED_ZONE] = name?.trim() || undefined;
}

/** `BUSINESS_TIMEZONE` on the box first, else the instance's own; undefined while neither says. */
export function configuredTimeZone(): string | undefined {
  return process.env.BUSINESS_TIMEZONE?.trim() || stored[STORED_ZONE];
}

/** The fallback if it is absent or not a real zone. */
export function resolveTimeZone(raw: string | undefined | null): string {
  const name = raw?.trim();
  if (!name) return FALLBACK_TIME_ZONE;
  try {
    // An unknown zone throws here rather than silently formatting as UTC.
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return name;
  } catch {
    return FALLBACK_TIME_ZONE;
  }
}

/**
 * The same on both sides of hydration: the browser has no `process.env`, so it reads the zone the root
 * layout stamped on `<html data-tz>`. Read per call, never cached or inlined at build time: the image is
 * built in CI and the variable is set on the box.
 */
export function displayTimeZone(): string {
  if (typeof document !== "undefined") {
    return resolveTimeZone(document.documentElement.dataset.tz);
  }
  return resolveTimeZone(configuredTimeZone());
}

/** `new Date()` reads it as UTC midnight. */
const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A bare "2026-09-14" is a CALENDAR date, so it is formatted in UTC: any zone west of it would print the
 * day before. Anything else is an instant and gets the instance's zone.
 */
export function formatZoneFor(value: Date | string | null | undefined): string {
  if (typeof value === "string" && PLAIN_DATE.test(value.trim())) return "UTC";
  return displayTimeZone();
}

/**
 * In `Date#getTimezoneOffset`'s sign: minutes to ADD to local to get UTC, so +04:00 is -240. For `<input
 * type="datetime-local">`, which reads and writes the reader's machine's zone. Per instant, since a DST
 * zone has two answers a year.
 */
export function displayZoneOffsetMinutes(at: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: displayTimeZone(),
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const at_ = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  // `hour` comes back as 24 at midnight under hour12:false in some ICU builds.
  const asUtc = Date.UTC(at_("year"), at_("month") - 1, at_("day"), at_("hour") % 24, at_("minute"), at_("second"));
  return Math.round((at.getTime() - asUtc) / 60_000);
}

/**
 * The instance zone's offset for a wall-clock string ("2026-09-14T09:00"). Two passes, not optional: the
 * first reads it as if it were UTC, which can land on the wrong side of a DST change. In the hour that
 * happens twice, the earlier is returned.
 */
export function zoneOffsetForWallClock(local: string): number {
  const guess = new Date(`${local}:00.000Z`);
  if (Number.isNaN(guess.getTime())) return displayZoneOffsetMinutes();
  const first = displayZoneOffsetMinutes(guess);
  return displayZoneOffsetMinutes(new Date(guess.getTime() + first * 60_000));
}

/** The city and the offset at `at` ("Dubai", "GMT+4"), never the IANA name in a label. */
export function zoneInWords(at: Date = new Date()): { city: string; offset: string } {
  const zone = displayTimeZone();
  const city = (zone.split("/").pop() ?? zone).replace(/_/g, " ");
  const offset =
    new Intl.DateTimeFormat("en-GB", { timeZone: zone, timeZoneName: "shortOffset" })
      .formatToParts(at)
      .find((part) => part.type === "timeZoneName")?.value ?? "";
  return { city, offset };
}

/** `YYYY-MM-DD`, in the browser as on the server. */
export function zoneToday(at: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: displayTimeZone(), year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}
