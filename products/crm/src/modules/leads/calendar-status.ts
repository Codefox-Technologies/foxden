import { businessTimeZone } from "@/config/env";
import type { Settings } from "@/modules/settings/registry";

/**
 * Pure. The gate in front of every automatic stage move by a meeting. Its settings are rows, not env, so
 * it can be switched off at once. The calendar sync reaches fourteen days back, so switching this on could
 * rewrite two weeks of lead history, which switching it off does not undo: hence the floor (nothing before
 * it was enabled) and the cap (a run that moves too many stops).
 */

export const CALENDAR_SOURCE = "calendar";
export const ARCTIC_SOURCE = "arctic";

export interface CalendarStatusGate {
  enabled: boolean;
  /** No meeting starting before this may move a lead. */
  floor: Date | null;
  cap: number;
  /** Blank = every meeting is one. */
  discoveryTitle: string;
}

type GateSettings = Pick<
  Settings,
  | "calendarLeadStatus"
  | "calendarLeadStatusFrom"
  | "calendarLeadStatusCap"
  | "discoveryMeetingTitle"
>;

export function calendarStatusGate(s: GateSettings): CalendarStatusGate {
  const floor = s.calendarLeadStatusFrom ? new Date(s.calendarLeadStatusFrom) : null;
  return {
    enabled: s.calendarLeadStatus,
    floor: floor && !Number.isNaN(floor.getTime()) ? floor : null,
    cap: s.calendarLeadStatusCap,
    discoveryTitle: s.discoveryMeetingTitle,
  };
}

/**
 * The one rule the booked move, the completed move and every rebook ask. Blank counts every meeting with
 * an outside attendee Fennec can find. A phrase counts only titles that contain it, ignoring case and
 * outer spaces. A meeting with no title is not a discovery.
 */
export function isDiscoveryMeeting(title: string | null, phrase: string): boolean {
  const wanted = phrase.trim().toLowerCase();
  return !wanted || (title ?? "").toLowerCase().includes(wanted);
}

/** `null` means it may. */
export type MoveRefusal = "off" | "no_floor" | "before_floor" | "not_discovery" | "capped";

/**
 * `moved` is how many leads this run has already moved. A missing floor moves nothing: what is historical
 * is unknown. The title is asked before the cap, so a full run never logs a meeting it would not have
 * moved anyway.
 */
export function refuseMove(
  gate: CalendarStatusGate,
  meetingStart: Date,
  moved: number,
  title: string | null,
): MoveRefusal | null {
  if (!gate.enabled) return "off";
  if (!gate.floor) return "no_floor";
  if (meetingStart.getTime() < gate.floor.getTime()) return "before_floor";
  if (!isDiscoveryMeeting(title, gate.discoveryTitle)) return "not_discovery";
  if (moved >= gate.cap) return "capped";
  return null;
}

const REFUSALS = new Set<string>(["off", "no_floor", "before_floor", "not_discovery", "capped"]);

/**
 * The gate turning the move away, rather than the lead answering. The calendar sync gives a refused
 * booking another turn, and never a second one to a booking it did look at. A title that is not a
 * discovery's keeps its turn too, so renaming the invite moves the lead on the next tick.
 */
export function isRefusal(result: string): result is MoveRefusal {
  return REFUSALS.has(result);
}

/**
 * Whether a booking the ledger already claimed is still owed its one look, because the timeline sync may
 * have been on long before the stage moves. Asks the floor and the title. The cap is not asked here: the
 * move itself checks it.
 */
export function mayReconsider(
  gate: CalendarStatusGate,
  meetingStart: Date,
  title: string | null,
): boolean {
  return refuseMove(gate, meetingStart, 0, title) === null;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * "Tue 22 Sep 14:00" in the business zone. The words are ours: Intl's `month: "short"` is "Sept" or "Sep"
 * depending on the ICU.
 */
export function meetingWhen(at: Date, timeZone = businessTimeZone()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone,
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value ?? "0");
  const [y, m, d] = [get("year"), get("month"), get("day")];
  // Midnight renders as 24 in some en-GB/ICU combinations.
  const hour = get("hour") % 24;
  const weekday = DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${weekday} ${d} ${MONTHS[m - 1]} ${pad(hour)}:${pad(get("minute"))}`;
}

/** `stage` is the instance's own label for the rung. */
export function movedSentence(input: {
  stage: string;
  person: string;
  at: Date;
  /** The rep, when there is one to name. */
  calendarOf?: string | null;
  /** True when Arctic recording the meeting is what moved it. */
  recorded?: boolean;
  timeZone?: string;
}): string {
  const when = meetingWhen(input.at, input.timeZone);
  const head = input.recorded
    ? `Moved to ${input.stage}: Arctic recorded the meeting with ${input.person} on ${when}`
    : `Moved to ${input.stage}: meeting with ${input.person} on ${when}`;
  return input.calendarOf ? `${head}, from ${input.calendarOf}'s calendar.` : `${head}.`;
}
