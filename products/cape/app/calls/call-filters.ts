import { MISSED_OUTCOMES } from "@/lib/reports/metrics";
import { unansweredOutbound } from "@/lib/outbound/outcomes";
import type { CallSummary } from "./types";

export type Period = "all" | "today" | "week";
/** Plan 03 P2: In / Out — `""` is both. */
export type Direction = "" | "inbound" | "outbound";
export type CallFilters = { period: Period; outcome: string; recording: boolean; direction?: Direction };
export const noFilters: CallFilters = { period: "all", outcome: "", recording: false, direction: "" };
/** The API's ceiling for one read; the filters work within what was loaded. */
export const CALL_LOAD_LIMIT = 200;

/** `zone`'s wall clock at `at`, read as if it were UTC: its offset is the difference. */
function wall(at: number, zone: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short" }).formatToParts(new Date(at)).map(x => [x.type, x.value]));
  return { utc: Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second), date: Date.UTC(+p.year, +p.month - 1, +p.day),
    isoDay: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(p.weekday) + 1 };
}
const DAY = 86_400_000;
/** The first instant of the local date `date` (a UTC midnight standing for it) in `zone`, from the tz database — a day
 * may be 23 or 25 hours long, and a zone that skips midnight starts the day at the jump (plan 02 BK-3). */
function dayStart(date: number, zone: string): number {
  const offset = (at: number) => wall(at, zone).utc - Math.floor(at / 1000) * 1000;
  const candidates = [date - offset(date - DAY / 2), date - offset(date + DAY / 2)].sort((a, b) => a - b);
  return candidates.find(at => wall(at, zone).date === date) ?? candidates[1];
}

/**
 * Midnight today, or midnight on this week's Monday (BK-2), in the centre's
 * reporting zone — the tenant calendar's, the same boundary Reports uses
 * (plan 02 P2) — never the browser's. Without a zone (an older payload), the
 * browser's own.
 */
export function periodStart(period: Period, now: Date, zone?: string): number | null {
  if (period === "all") return null;
  const tz = zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = wall(now.getTime(), tz);
  return dayStart(period === "week" ? today.date - (today.isoDay - 1) * DAY : today.date, tz);
}

/** A recording "exists" while its audio is ready or on its way, not once retention removed it. */
export function hasRecording(call: CallSummary) {
  return !!call.recording && call.recording.importState !== "deleted-by-retention";
}

/**
 * The outcome filter's values, as the list's menu names them. Beside the wrap-up outcomes: the groups and system
 * outcomes Reports drills into (stage 4b) — "Answered" is any call an agent took (a wrap-up outcome or `handled`),
 * "Missed" every §4.11 missed-call outcome (the same list Reports counts), then each of those by name.
 */
export const OUTCOME_FILTERS: [string, string][] = [["", "Any outcome"], ["answered", "Answered"], ["resolved", "Resolved"], ["follow_up", "Follow up"],
  ["wrong_number", "Wrong number"], ["not_interested", "Not interested"], ["other", "Other"], ["handled", "Handled"], ["none", "No outcome"],
  ["missed", "Missed"], ["voicemail", "Voicemail"], ["abandoned", "Abandoned"], ["timed-out", "Timed out"], ["closed-hours", "Closed hours"],
  ["rejected", "Rejected"], ["unserved-unknown", "Unserved"],
  // Plan 03 P2: an outbound call's wrap-up outcomes, and the ones that never connected ("No answer" is all of them).
  ["interested", "Interested"], ["call_back_later", "Call back later"], ["do_not_call", "Do not call"], ["left_voicemail", "Left voicemail"],
  ["machine_no_message", "Machine, no message"], ["unanswered", "We called · no answer"]];
const DIRECTIONS: Direction[] = ["", "inbound", "outbound"];
const PERIODS: Period[] = ["all", "today", "week"];

/** Filters from a link (`?period=today&outcome=missed&recording=1`): Reports' drill-downs. Anything unknown is no filter. */
export function filtersFromSearch(search: string): CallFilters {
  const p = new URLSearchParams(search), period = p.get("period") as Period, outcome = p.get("outcome") ?? "", direction = (p.get("direction") ?? "") as Direction;
  return { period: PERIODS.includes(period) ? period : "all", outcome: OUTCOME_FILTERS.some(([value]) => value === outcome) ? outcome : "",
    recording: p.get("recording") === "1", ...(direction && DIRECTIONS.includes(direction) ? { direction } : {}) };
}

const missed = (outcome: string | null) => !!outcome && (MISSED_OUTCOMES as readonly string[]).includes(outcome);
function outcomeMatches(call: CallSummary, filter: string) {
  if (filter === "none") return noWrapUpOutcome(call);
  // A call we placed that nobody answered is neither answered nor missed (plan 03 P2).
  if (filter === "answered") return !!call.outcome && !missed(call.outcome) && !unansweredOutbound(call.outcome);
  if (filter === "unanswered") return call.direction === "outbound" && unansweredOutbound(call.outcome);
  if (filter === "missed") return missed(call.outcome);
  return call.outcome === filter;
}

/** "No outcome" is no wrap-up outcome: nothing at all, or `handled` — an answered call nobody wrapped up (OC-3, stage 2a). */
function noWrapUpOutcome(call: CallSummary) {
  return !call.outcome || call.outcome === "handled";
}

export function filterCalls(calls: CallSummary[], filters: CallFilters, now = new Date(), zone?: string): CallSummary[] {
  const from = periodStart(filters.period, now, zone);
  return calls.filter(call => (from === null || Date.parse(call.startedAt) >= from)
    && (!filters.direction || (call.direction ?? "inbound") === filters.direction)
    && (!filters.outcome || outcomeMatches(call, filters.outcome))
    && (!filters.recording || hasRecording(call)));
}

/** Stage 1 close-out: what became of a call, as the calls list's line-up and row lights count it. `open`: closed with no
 * outcome yet (an older call, or one still being settled). */
export type CallResult = "live" | "answered" | "missed" | "unanswered" | "open";
export function callResult(call: CallSummary): CallResult {
  if (call.state === "live") return "live";
  if (!call.outcome) return "open";
  if (missed(call.outcome)) return "missed";
  if (unansweredOutbound(call.outcome)) return "unanswered";
  return "answered";
}
const RESULT_ORDER: CallResult[] = ["live", "answered", "missed", "unanswered", "open"];
/** The line-up's segments: each result with its count, in a fixed order, none-counts left out. */
export function lineup(calls: CallSummary[]): [CallResult, number][] {
  const counts = new Map<CallResult, number>();
  for (const call of calls) counts.set(callResult(call), (counts.get(callResult(call)) ?? 0) + 1);
  return RESULT_ORDER.filter(result => counts.has(result)).map(result => [result, counts.get(result)!]);
}
/** The local date (`YYYY-MM-DD`) of an instant in `zone` — the list starts a new day where this changes. */
export function dayOf(iso: string, zone?: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}
