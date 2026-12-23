import type { CallerHistory, CallerHistoryRow, TapeMark } from "@/lib/calls/caller-history";
import { unservedWords } from "../calls/caller-links";
import { agentsLabel } from "../calls/recording-marks";
import { outcomeLabel } from "../calls/types";
import { zoneName } from "../worklist/due-words";

/** Times are the centre's (the route sends its zone), so they read the same for every agent, wherever their browser is. */
export type OfferCallerHistory = CallerHistory & { zone: string; tape: TapeMark[] };

const TAPE_DAYS = 90;
const DAY = 86_400_000;

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

function spanWords(from: string, now: number): string {
  const days = Math.floor((now - Date.parse(from)) / DAY);
  if (days < 1) return "today";
  if (days < TAPE_DAYS) return plural(days, "day");
  const months = Math.floor(days / 30.44);
  return months < 24 ? plural(months, "month") : plural(Math.floor(days / 365.25), "year");
}

/** "3 calls with this number before, the first 9 days ago": the earlier calls, and how long since the first. Null for a first call. */
export function countWords(h: CallerHistory, now: number): string | null {
  if (!h.totals.contacts || !h.totals.firstSeen) return null;
  const span = spanWords(h.totals.firstSeen, now);
  return `${plural(h.totals.contacts, "call")} with this number before, ${span === "today" ? "all today" : `the first ${span} ago`}.`;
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

export function whenWords(iso: string, now: number, zone: string): string {
  const at = Date.parse(iso), then = zoneParts(at, zone), today = zoneParts(now, zone);
  const ago = Math.round((today.day - then.day) / DAY);
  // The zone's own short name (SAST, BST, EST), not just South Africa's (en-ZA alone calls London "GMT+1").
  const name = zoneName(zone, new Date(at));
  const date = ago === 0 ? "Today" : ago === 1 ? "Yesterday"
    : ago > 1 && ago < 7 ? WEEKDAYS[new Date(then.day).getUTCDay()]
    : `${then.date} ${MONTHS[then.month]}${then.year !== today.year ? ` ${then.year}` : ""}`;
  return `${date} ${then.time}${name ? ` ${name}` : ""}`;
}

/** Fixed width for the mono column. */
export function dateWords(iso: string, now: number, zone: string): string {
  const then = zoneParts(Date.parse(iso), zone);
  return `${String(then.date).padStart(2, "0")} ${MONTHS[then.month]}${then.year !== zoneParts(now, zone).year ? ` ${then.year}` : ""} ${then.time}`;
}

export function outcomeWords(row: Pick<CallerHistoryRow, "contact" | "outcome" | "outcomeLabel">): string | null {
  if (row.contact === "live") return "Live now";
  if (!row.outcome) return null;
  return unservedWords[row.outcome] ?? outcomeLabel(row.outcome, row.outcomeLabel);
}

export function lastLine(row: CallerHistoryRow, now: number, zone: string): string[] {
  const outcome = outcomeWords(row);
  return [whenWords(row.startedAt, now, zone), `${row.direction === "outbound" ? "We called · " : ""}${row.lineLabel || "Unlabelled number"}`, ...(row.agentNames.length ? [agentsLabel(row.agentNames)] : []),
    ...(outcome ? [outcome] : []), ...(row.note ? [`“${row.note}”`] : [])];
}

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

/** Never "first call" when it cannot know. */
export function lookupWords(h: CallerHistory): string | null {
  switch (h.lookup) {
    case "withheld": return "Number withheld: no history";
    case "unrecognised": return "Not a readable number: no history";
    case "no-number": return "No caller number: no history";
    case "not-indexed": return "History not ready yet";
  }
  if (h.totals.contacts) return null;
  return h.incomplete ? "No earlier calls found: some numbers are still being indexed" : "First call from this number";
}

/** Where a contact sits on the tape, 0 (90 days ago) to 1 (now); null when older. */
