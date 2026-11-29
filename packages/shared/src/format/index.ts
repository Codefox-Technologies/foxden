/**
 * The suite's display formatters, written once. Defaults: Pampas' relative
 * ladder (both directions, every locale), Fennec's en-GB 24-hour dates, Pulse's
 * day labels. Plain `Intl`, no date library, no DOM: Pulse's web app imports it
 * through its `packages/shared` symlink, and Arctic's bot-service is plain Node.
 */

export type DateInput = Date | string | number;

/** What every formatter prints for a missing or unparseable date. */
const EMPTY = "—";

function toDate(input: DateInput | null | undefined): Date | null {
  if (input === null || input === undefined || input === "") return null;
  const d = input instanceof Date ? input : new Date(input);
  return Number.isNaN(d.getTime()) ? null : d;
}

/* ---------------------------------------------------------- relative time -- */

export type RelativeTimeOptions = {
  /** The instant "now" means; tests and live tickers pass one. */
  now?: DateInput;
  /** Wording only. Defaults to "en". */
  locale?: string;
  /** "long" — "5 minutes ago"; "narrow" — "5m ago" (Arctic's and Corsac's compact rows). */
  style?: Intl.RelativeTimeFormatStyle;
  /** Past this many days either way, print a short date instead of "3 months ago". */
  dateAfterDays?: number;
};

const LADDER: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 31_536_000],
  ["month", 2_592_000],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
];

/**
 * "just now", "5 minutes ago", "in 3 days". Under a minute is "just now" behind
 * and "now" ahead, so a clock a few seconds out never prints "in 3 seconds".
 */
export function formatRelativeTime(
  input: DateInput | null | undefined,
  { now = Date.now(), locale = "en", style = "long", dateAfterDays }: RelativeTimeOptions = {},
): string {
  const d = toDate(input);
  if (!d) return EMPTY;
  const nowMs = toDate(now)?.getTime() ?? Date.now();
  const seconds = (d.getTime() - nowMs) / 1_000;
  const abs = Math.abs(seconds);
  if (dateAfterDays !== undefined && abs > dateAfterDays * 86_400) return shortDate(d, { now: nowMs });
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style });
  for (const [unit, span] of LADDER) {
    if (abs >= span) return rtf.format(Math.round(seconds / span), unit);
  }
  return seconds <= 0 && locale.startsWith("en") ? "just now" : rtf.format(0, "second");
}

/* ------------------------------------------------------------------ dates -- */

export type DateOptions = {
  /** Defaults to "en-GB": "10 Sept 2026", 24-hour clock — the house format. */
  locale?: string;
  /** The zone to render in; the runtime's own when unset. */
  timeZone?: string;
  /**
   * Name the zone after the time of day: "10 Sept 2026, 14:05 Europe/London". An absolute time a person reads
   * carries its zone, so a page painted in UTC on the server and one repainted in the reader's zone can never be
   * mistaken for each other. Read only by the formatters that print a time (`formatDateTime`, `clockTime`).
   */
  zone?: boolean;
};

/** The IANA name of the zone a time renders in: the one asked for, else the runtime's own. */
export function timeZoneLabel(timeZone?: string): string {
  return timeZone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
}

function format(input: DateInput | null | undefined, opts: DateOptions, fields: Intl.DateTimeFormatOptions): string {
  const d = toDate(input);
  if (!d) return EMPTY;
  const text = new Intl.DateTimeFormat(opts.locale ?? "en-GB", { ...fields, timeZone: opts.timeZone }).format(d);
  return opts.zone && fields.hour ? `${text} ${timeZoneLabel(opts.timeZone)}` : text;
}

/** "10 Sept 2026". */
export function formatDate(input: DateInput | null | undefined, opts: DateOptions = {}): string {
  return format(input, opts, { day: "numeric", month: "short", year: "numeric" });
}

/**
 * "10 Sept 2026, 14:05": always with the year, since histories run for years. The suite's one absolute date and
 * time; with `zone: true`, "10 Sept 2026, 14:05 UTC". A product never hand-rolls `toLocaleString` or an
 * `Intl.DateTimeFormat` to show one; in React, brand's `LocalTime` draws it
 * in the reader's zone.
 */
export function formatDateTime(input: DateInput | null | undefined, opts: DateOptions = {}): string {
  return format(input, opts, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** "14:05" — for a row whose day group already names the day. */
export function clockTime(input: DateInput | null | undefined, opts: DateOptions = {}): string {
  return format(input, opts, { hour: "2-digit", minute: "2-digit" });
}

/** "10 Sept" this year, "10 Sept 2025" otherwise — compact enough for a card footer. */
export function shortDate(input: DateInput | null | undefined, opts: DateOptions & { now?: DateInput } = {}): string {
  const d = toDate(input);
  if (!d) return EMPTY;
  const sameYear = d.getFullYear() === (toDate(opts.now ?? Date.now()) ?? new Date()).getFullYear();
  return format(d, opts, { day: "numeric", month: "short", year: sameYear ? undefined : "numeric" });
}

/** Whole calendar days from `now` to `d`, in the runtime's zone: -1 is yesterday. */
function dayDiff(d: Date, now: Date): number {
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  return Math.round((start(d) - start(now)) / 86_400_000);
}

/** A timeline's day separator: "Today", "Yesterday", "Tomorrow", then "Monday 10 Sept" this year and "10 Sept 2025" before it. */
export function dayLabel(input: DateInput | null | undefined, opts: DateOptions & { now?: DateInput } = {}): string {
  const d = toDate(input);
  if (!d) return EMPTY;
  const now = toDate(opts.now ?? Date.now()) ?? new Date();
  const diff = dayDiff(d, now);
  if (diff === 0) return "Today";
  if (diff === -1) return "Yesterday";
  if (diff === 1) return "Tomorrow";
  return d.getFullYear() === now.getFullYear()
    ? format(d, opts, { weekday: "long", day: "numeric", month: "short" })
    : formatDate(d, opts);
}

/* ---------------------------------------------------------- sizes, spans -- */

/** "512 B", "1.5 KB", "340.2 MB" — binary steps, one decimal at most. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let amount = bytes / 1024;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit += 1;
  }
  return `${new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 }).format(amount)} ${units[unit]}`;
}

export type DurationOptions = {
  /** "short" — "1h 5m", "4m 30s", "45s"; "clock" — "1:05:03", "4:30". */
  style?: "short" | "clock";
  /** Round to whole minutes first ("12m", "1h 5m") — for chips where seconds are noise. */
  minutes?: boolean;
};

/** A span in **seconds** (not ms). The short form names at most the two largest units and drops a zero one. */
export function formatDuration(seconds: number, { style = "short", minutes = false }: DurationOptions = {}): string {
  let total = Math.max(0, Math.round(seconds));
  if (minutes) total = Math.round(total / 60) * 60;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (style === "clock") {
    const ss = String(s).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
  }
  if (h) return m ? `${h}h ${m}m` : `${h}h`;
  if (m) return s ? `${m}m ${s}s` : `${m}m`;
  return minutes ? "0m" : `${s}s`;
}

/* --------------------------------------------------------------- initials -- */

/**
 * "Ada Lovelace" → "AL", "ada.lovelace@x" → "AL". A signature passes
 * `max: Infinity` to keep every word ("J R R Tolkien" → "JRRT"); "?" when empty.
 * A bracketed aside is not part of the name ("Fennec Agent (MCP)" → "FA", not
 * "F("), and a word's leading punctuation is skipped ("'Ada" → "A").
 */
export function initialsOf(source: string, max = 2): string {
  const trimmed = source.trim();
  const bare = trimmed.replace(/\s*[([][^)\]]*[)\]]/g, "").trim();
  const s = bare || trimmed;
  const words = (s.includes("@") ? s.split("@")[0]!.split(/[.\-_+]/) : s.split(/\s+/))
    .map((w) => w.replace(/^[^\p{L}\p{N}]+/u, ""))
    .filter(Boolean);
  const picked = words.length > max ? [...words.slice(0, max - 1), words[words.length - 1]!] : words;
  return picked.map((w) => w[0]!.toUpperCase()).join("") || "?";
}
