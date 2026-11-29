/**
 * The one zone this instance renders dates in.
 *
 * Extracted from `config/env.ts` for the same reason `phone-regions.ts` was:
 * `components/ui.tsx` is imported by client and server components alike, and
 * pulling `config/env.ts` in for one string would drag zod and the shared env
 * package into the browser bundle.
 *
 * Until now the app used three different zones at once and never said so:
 *
 *   - `isBusinessDay`, response SLAs and the Reports date pills used
 *     `BUSINESS_TIMEZONE` (then defaulting to Asia/Dubai);
 *   - `formatDate`/`formatDateTime` passed no `timeZone` at all, so on the
 *     server they rendered in the container's zone — and nothing sets `TZ` in
 *     the Dockerfile or the compose files, so that is UTC;
 *   - the same two functions in a client component rendered in whatever zone
 *     the reader's laptop is set to.
 *
 * A deal created at 02:00 in Dubai is 22:00 UTC the day before. The server-
 * rendered list said one date, the client-rendered board said another, and the
 * Reports "today" pill counted it under a third. All three were defensible on
 * their own; together they meant the CRM had no answer to "what day did this
 * happen".
 */

/**
 * What an instance gets while nobody has said: UTC, never one country's clock
 * (Anselm: a fresh install must not silently be Dubai). The Overview
 * asks the first admin for theirs.
 */
export const FALLBACK_TIME_ZONE = "UTC";

/**
 * The zones the business clock's picker offers, in the runtime's order, with
 * the fallback first: `Intl.supportedValuesOf` lists no "UTC", so a fresh
 * install's zone was not an option and the picker opened on Africa/Abidjan
 * (smoke test).
 */
export function pickerZones(supported: readonly string[]): string[] {
  return supported.includes(FALLBACK_TIME_ZONE) ? [...supported] : [FALLBACK_TIME_ZONE, ...supported];
}

// ponytail: one value per server process, as `date-format.ts` keeps its own:
// set by every settings read (`getSettings`) and before the first request or
// job (instrumentation, the worker and the MCP server read settings at start).
const STORED_ZONE = Symbol.for("fennec.storedTimeZone");
const stored = globalThis as { [STORED_ZONE]?: string };

/** The zone stored on the instance (`business_timezone`), as the last settings read found it. */
export function rememberStoredTimeZone(name: string | undefined): void {
  stored[STORED_ZONE] = name?.trim() || undefined;
}

/** The zone somebody chose: `BUSINESS_TIMEZONE` on the box first, else the instance's own; undefined while neither says. */
export function configuredTimeZone(): string | undefined {
  return process.env.BUSINESS_TIMEZONE?.trim() || stored[STORED_ZONE];
}

/** An IANA zone name, or the fallback if it is absent or not a real zone. */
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
 * The zone to render a date in, resolved the same way on both sides of the
 * hydration boundary.
 *
 * `process.env.BUSINESS_TIMEZONE` exists on the server and is `undefined` in
 * the browser — Next only inlines `NEXT_PUBLIC_*` — so a client component
 * reading it would quietly format every date in Asia/Dubai regardless of what
 * the instance is configured for. The root layout therefore stamps the
 * resolved zone onto `<html data-tz>`, and the browser reads it back from
 * there: the same string the server used for the same markup, so the first
 * client render matches the server's byte for byte.
 *
 * Reading it per call rather than caching in a module variable is deliberate.
 * The attribute is server-rendered per request, which is what keeps this a
 * runtime setting: an operator changing `BUSINESS_TIMEZONE` and restarting
 * gets the new zone on the next page, with no rebuild. A build-time inline
 * (`next.config.ts`'s `env`) would have looked identical and silently ignored
 * them, because the image is built in CI and the variable is set on the box.
 */
export function displayTimeZone(): string {
  if (typeof document !== "undefined") {
    return resolveTimeZone(document.documentElement.dataset.tz);
  }
  return resolveTimeZone(configuredTimeZone());
}

/** A bare `YYYY-MM-DD`, which `new Date()` reads as UTC midnight. */
const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The zone to render one value in.
 *
 * A `date` column arrives as "2026-09-14" and is a CALENDAR date — an expected
 * close, a payout date, a target period — not an instant. `new Date()` reads it
 * as UTC midnight, so formatting it in a zone WEST of UTC prints the day
 * before: on `America/New_York` every one of the dozen date-only columns
 * rendered a day early. Formatting those in UTC is not a timezone decision, it
 * is the absence of one — the string already says which day it is.
 *
 * Anything else is an instant and gets the instance's zone, which is the whole
 * point of `displayTimeZone`.
 */
export function formatZoneFor(value: Date | string | null | undefined): string {
  if (typeof value === "string" && PLAIN_DATE.test(value.trim())) return "UTC";
  return displayTimeZone();
}

/**
 * The instance zone's UTC offset at an instant, in `Date#getTimezoneOffset`'s
 * sign convention (minutes to ADD to local to get UTC, so +04:00 is -240).
 *
 * It exists for `<input type="datetime-local">`, which has no zone of its own:
 * the browser reads and writes whatever the reader's machine is set to. Every
 * other date in the app renders on the instance's clock, so a rep on a trip saw
 * a deal's agreed start move — and, worse, saving the form wrote it back
 * shifted. `deals/datetime.ts` already took an `offsetMinutes` argument for
 * exactly this; nothing passed one.
 *
 * Computed per instant rather than cached: a DST zone has two answers a year,
 * and the whole point of resolving through `Intl` is to be right in both.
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
 * The instance zone's offset for a wall-clock string ("2026-09-14T09:00"), for
 * turning what a person typed into an instant.
 *
 * Two passes, and they are not optional. The only handle on a wall clock is to
 * read it as if it were UTC, which puts the guess |offset| hours away from the
 * instant it is meant to describe — four hours on Asia/Dubai. That is harmless
 * all year except across a DST change, where those four hours are exactly what
 * decides which side of the transition you land on, and the saved time comes
 * out an hour wrong. The second pass asks again at the instant the first one
 * produced.
 *
 * The one case it cannot resolve is the ambiguous hour of a fall-back, which
 * genuinely happens twice and which no amount of passes can disambiguate. The
 * earlier of the two is returned, which is what every other library does.
 */
export function zoneOffsetForWallClock(local: string): number {
  const guess = new Date(`${local}:00.000Z`);
  if (Number.isNaN(guess.getTime())) return displayZoneOffsetMinutes();
  const first = displayZoneOffsetMinutes(guess);
  return displayZoneOffsetMinutes(new Date(guess.getTime() + first * 60_000));
}

/**
 * The instance's zone said plainly, for a field that takes a time: the city
 * and the offset at `at` ("Dubai", "GMT+4"), never the IANA name in a label.
 */
export function zoneInWords(at: Date = new Date()): { city: string; offset: string } {
  const zone = displayTimeZone();
  const city = (zone.split("/").pop() ?? zone).replace(/_/g, " ");
  const offset =
    new Intl.DateTimeFormat("en-GB", { timeZone: zone, timeZoneName: "shortOffset" })
      .formatToParts(at)
      .find((part) => part.type === "timeZoneName")?.value ?? "";
  return { city, offset };
}

/** Today's calendar day on the instance's clock, `YYYY-MM-DD`, in the browser as on the server. */
export function zoneToday(at: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: displayTimeZone(), year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}
