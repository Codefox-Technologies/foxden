import type { CallerHistory, CallerHistoryRow, TapeMark } from "@/lib/calls/caller-history";
import { unservedWords } from "../calls/caller-links";
import { agentsLabel } from "../calls/recording-marks";
import { outcomeLabel } from "../calls/types";
import { zoneName } from "../worklist/due-words";

/**
 * Plan 02 P1, the console half: what the offer card and the in-call panel say about the caller, in words. Pure, so
 * the words are tested here and the components only draw. Times are the centre's (the route sends its zone), so
 * "Last: Tue 14:02 SAST" is the same clock for every agent, wherever their browser is.
 */
export type OfferCallerHistory = CallerHistory & { zone: string; tape: TapeMark[] };

export const TAPE_DAYS = 90;
const DAY = 86_400_000;

export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** How long ago `from` was, as a span: "today", "7 days", "4 months", "2 years". */
export function spanWords(from: string, now: number): string {
  const days = Math.floor((now - Date.parse(from)) / DAY);
  if (days < 1) return "today";
  if (days < TAPE_DAYS) return plural(days, "day");
  const months = Math.floor(days / 30.44);
  return months < 24 ? plural(months, "month") : plural(Math.floor(days / 365.25), "year");
}

/** "3rd call · 7 days": the ringing call counted after every earlier one, and how long since the first. Null for a first call. */
export function countWords(h: CallerHistory, now: number): string | null {
  if (!h.totals.contacts || !h.totals.firstSeen) return null;
  return `${ordinal(h.totals.contacts + 1)} call · ${spanWords(h.totals.firstSeen, now)}`;
}

function zoneParts(at: number, zone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at).map(p => [p.type, p.value]));
  return { day: Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)), year: Number(parts.year), month: Number(parts.month) - 1,
    date: Number(parts.day), time: `${parts.hour}:${parts.minute}` };
}
// Fixed names: ICU's short month changes between versions ("Sep" / "Sept").
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A contact's time on the centre's clock: "Today 14:02 SAST", "Yesterday …", "Tue …" within the week, then "12 Sep …". */
export function whenWords(iso: string, now: number, zone: string): string {
  const at = Date.parse(iso), then = zoneParts(at, zone), today = zoneParts(now, zone);
  const ago = Math.round((today.day - then.day) / DAY);
  // The zone's own short name — SAST, BST, EST — not just South Africa's (en-ZA alone calls London "GMT+1").
  const name = zoneName(zone, new Date(at));
  const date = ago === 0 ? "Today" : ago === 1 ? "Yesterday"
    : ago > 1 && ago < 7 ? WEEKDAYS[new Date(then.day).getUTCDay()]
    : `${then.date} ${MONTHS[then.month]}${then.year !== today.year ? ` ${then.year}` : ""}`;
  return `${date} ${then.time}${name ? ` ${name}` : ""}`;
}

/** The in-call rows' date, fixed width for the mono column: "06 Oct 14:02" (a year only when it is not this one). */
export function dateWords(iso: string, now: number, zone: string): string {
  const then = zoneParts(Date.parse(iso), zone);
  return `${String(then.date).padStart(2, "0")} ${MONTHS[then.month]}${then.year !== zoneParts(now, zone).year ? ` ${then.year}` : ""} ${then.time}`;
}

/** What became of a contact, in words: live, the worklist's words for a missed call, else the outcome's name. */
export function outcomeWords(row: Pick<CallerHistoryRow, "contact" | "outcome" | "outcomeLabel">): string | null {
  if (row.contact === "live") return "Live now";
  if (!row.outcome) return null;
  return unservedWords[row.outcome] ?? outcomeLabel(row.outcome, row.outcomeLabel);
}

/** The last contact as the offer's one line: when, line, who, outcome, the quoted note — each only where there is one. */
export function lastLine(row: CallerHistoryRow, now: number, zone: string): string[] {
  const outcome = outcomeWords(row);
  return [whenWords(row.startedAt, now, zone), `${row.direction === "outbound" ? "Outbound · " : ""}${row.lineLabel || "Unlabelled number"}`, ...(row.agentNames.length ? [agentsLabel(row.agentNames)] : []),
    ...(outcome ? [outcome] : []), ...(row.note ? [`“${row.note}”`] : [])];
}

/** What this number still has waiting in the worklist, and who has it: "1 voicemail waiting · Sam claimed". */
export function workWords(h: CallerHistory): string | null {
  const total = h.totals.openWork, items = h.openWork;
  if (!total) return null;
  // The list is the oldest ten: past that the kinds are not all known, only the count.
  if (total > items.length) return `${total} callbacks waiting`;
  const voicemails = items.filter(i => i.kind === "voicemail").length, missed = items.length - voicemails;
  const what = [voicemails ? plural(voicemails, "voicemail") : null, missed ? plural(missed, "missed call") : null].filter(Boolean).join(" and ");
  const claimed = items.filter(i => i.state === "claimed"), names = [...new Set(claimed.map(i => i.claimedBy).filter((n): n is string => !!n))];
  const who = !claimed.length ? "" : names.length === 1 ? names[0] : names.length === 2 && claimed.length === 2 ? names.join(" and ") : String(claimed.length);
  return `${what} waiting${who ? ` · ${who} claimed` : ""}`;
}

/** Why there is no history to show, or that this is a first call; null when there is history. Never "first call" when it cannot know. */
export function lookupWords(h: CallerHistory): string | null {
  switch (h.lookup) {
    case "withheld": return "Number withheld: no history";
    case "unrecognised": return "Not a number Cape can read: no history";
    case "no-number": return "No caller number: no history";
    case "not-indexed": return "History not indexed yet";
  }
  if (h.totals.contacts) return null;
  return h.incomplete ? "No earlier calls found: some numbers are still being indexed" : "First call from this number";
}

/** Where a contact sits on the tape, 0 (90 days ago) to 1 (now); null when older. */
export function tapeX(iso: string, now: number, days = TAPE_DAYS): number | null {
  const x = 1 - (now - Date.parse(iso)) / (days * DAY);
  return x < 0 ? null : Math.min(1, x);
}
