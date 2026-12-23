import { clockTime, formatDate as houseDate, formatDateTime as houseDateTime, type DateInput } from "@codefox/shared/format";

/**
 * The instance setting `date_format`. Times and relative times ("3d ago") are not dates and stay as they
 * are. Client-safe on purpose, like `time-zone.ts`.
 */
export const DATE_FORMATS = ["DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD", "D MMM YYYY"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];
export const FALLBACK_DATE_FORMAT: DateFormat = "DD/MM/YYYY";

/** However it was capitalised; null for anything else. */
export function parseDateFormat(raw: unknown): DateFormat | null {
  const text = String(raw ?? "").trim().toUpperCase();
  return DATE_FORMATS.find((format) => format === text) ?? null;
}

// One value per server process, kept current by every settings read and set before the first request
// (`instrumentation.ts`). On `globalThis`, not in a module variable: Next loads this module once for the
// server components and again for rendering the client ones.
const SERVER_FORMAT = Symbol.for("fennec.dateFormat");
const server = globalThis as { [SERVER_FORMAT]?: DateFormat };

export function rememberDateFormat(format: DateFormat): void {
  server[SERVER_FORMAT] = format;
}

/**
 * The same on both sides of hydration: the server's own value, and in the browser the one the root layout
 * stamped on `<html data-date-format>`.
 */
export function displayDateFormat(): DateFormat {
  if (typeof document !== "undefined") {
    return parseDateFormat(document.documentElement.dataset.dateFormat) ?? FALLBACK_DATE_FORMAT;
  }
  return server[SERVER_FORMAT] ?? FALLBACK_DATE_FORMAT;
}

/**
 * "14 Oct" or "Oct 14": the month first where the numeric dates put it first. A call that also writes a
 * time passes `hourCycle: "h23"`, so the clock stays at 24 hours.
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

/** Read in `timeZone`; a dash for none, as the shared helper prints. */
export function formatDateAs(input: DateInput | null | undefined, format: DateFormat, timeZone?: string): string {
  return (input != null && input !== "" && numeric(input, format, timeZone)) || houseDate(input, { timeZone });
}

/** "14/09/2026, 14:05", on the 24-hour clock. */
export function formatDateTimeAs(input: DateInput | null | undefined, format: DateFormat, timeZone?: string): string {
  const date = input != null && input !== "" ? numeric(input, format, timeZone) : null;
  return date ? `${date}, ${clockTime(input, { timeZone })}` : houseDateTime(input, { timeZone });
}
