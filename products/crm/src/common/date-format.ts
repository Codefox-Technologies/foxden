import { clockTime, formatDate as houseDate, formatDateTime as houseDateTime, type DateInput } from "@codefox/shared/format";

/**
 * How a calendar date reads wherever Fennec shows one: the instance setting
 * `date_format` (Settings → Options, `set_setting`). Bastian: default
 * to DD/MM/YYYY. "D MMM YYYY" is the house style it had before ("12 Oct 2026"),
 * which the shared helper keeps for every other product. Times and relative
 * times ("3d ago") are not dates and stay as they are.
 *
 * Client-safe on purpose, like `time-zone.ts`: `components/ui.tsx` is imported
 * by server and client components alike.
 */
export const DATE_FORMATS = ["DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD", "D MMM YYYY"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];
export const FALLBACK_DATE_FORMAT: DateFormat = "DD/MM/YYYY";

/** One of the four, however it was capitalised; null for anything else. */
export function parseDateFormat(raw: unknown): DateFormat | null {
  const text = String(raw ?? "").trim().toUpperCase();
  return DATE_FORMATS.find((format) => format === text) ?? null;
}

// ponytail: one value per server process, kept current by every settings read
// (`getSettings`, which every request makes) and set before the first request
// (`instrumentation.ts`). The setting is instance-wide, so one value is right;
// a request in flight while an admin changes it may still draw the old one.
// On `globalThis`, not in a module variable: Next loads this module once for
// the server components and again for rendering the client ones, and a client
// component drawn on the server has to see what the settings read set.
const SERVER_FORMAT = Symbol.for("fennec.dateFormat");
const server = globalThis as { [SERVER_FORMAT]?: DateFormat };

export function rememberDateFormat(format: DateFormat): void {
  server[SERVER_FORMAT] = format;
}

/**
 * The format to draw in, the same on both sides of the hydration boundary: the
 * server's own value, and in the browser the one the root layout stamped on
 * `<html data-date-format>` from the same read, as `displayTimeZone` does.
 */
export function displayDateFormat(): DateFormat {
  if (typeof document !== "undefined") {
    return parseDateFormat(document.documentElement.dataset.dateFormat) ?? FALLBACK_DATE_FORMAT;
  }
  return server[SERVER_FORMAT] ?? FALLBACK_DATE_FORMAT;
}

/**
 * The locale a date written in words reads in ("14 Oct" or "Oct 14"): the
 * month first where the numeric dates put it first, else the house's. Only the
 * order follows the setting: a call that also writes a time passes
 * `hourCycle: "h23"`, so the clock stays at 24 hours either way.
 */
export function dateLocale(format: DateFormat = displayDateFormat()): "en-US" | "en-GB" {
  return format === "MM/DD/YYYY" ? "en-US" : "en-GB";
}

/** "14/09/2026", "09/14/2026" or "2026-09-14"; null for "D MMM YYYY", which is the shared helper's. */
function numeric(input: DateInput, format: DateFormat, timeZone: string | undefined): string | null {
  if (format === "D MMM YYYY") return null;
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return null;
  // Digits only, so every runtime's locale data writes the same string.
  const parts = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "2-digit", year: "numeric", timeZone }).formatToParts(d);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  const [dd, mm, yyyy] = [part("day"), part("month"), part("year")];
  return format === "DD/MM/YYYY" ? `${dd}/${mm}/${yyyy}` : format === "MM/DD/YYYY" ? `${mm}/${dd}/${yyyy}` : `${yyyy}-${mm}-${dd}`;
}

/** A date in `format`, read in `timeZone`; "—" for none, as the shared helper prints. */
export function formatDateAs(input: DateInput | null | undefined, format: DateFormat, timeZone?: string): string {
  return (input != null && input !== "" && numeric(input, format, timeZone)) || houseDate(input, { timeZone });
}

/** The same date, then the time on the 24-hour clock: "14/09/2026, 14:05". */
export function formatDateTimeAs(input: DateInput | null | undefined, format: DateFormat, timeZone?: string): string {
  const date = input != null && input !== "" ? numeric(input, format, timeZone) : null;
  return date ? `${date}, ${clockTime(input, { timeZone })}` : houseDateTime(input, { timeZone });
}
