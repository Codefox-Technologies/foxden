import { businessTimeZone } from "@/config/env";
import type { Settings } from "@/modules/settings/registry";

/**
 * The gate in front of every automatic lead-stage move, and the sentences the
 * moves leave behind.
 *
 * Play 19 changes the numbers the business reads on a Friday, so it needs to be
 * switchable back in a second — which rules out an env-backed `features.*`
 * predicate, because those need a deploy and a restart. These are rows in
 * `app_settings`, flippable from Settings → Options or over MCP, taking effect
 * on the next request. Everything here is pure and unit-tested; the two loops
 * (the ten-minute calendar sync, the Arctic webhook) ask it and then act.
 *
 * The fourth knob, `discovery_meeting_title`, says which meetings the play is
 * about at all. A buyer also sits in scoping, audit and commercials meetings,
 * and none of those is a discovery booked, held or missed.
 *
 * The floor and the cap exist only to stop the same accident. The calendar sync's
 * window reaches fourteen days into the past and a rep connecting Google for
 * the first time drains a backlog, so switching this on naively would rewrite
 * two weeks of lead history in one silent pass. That is the one failure here
 * that turning the flag off does NOT undo, which is why there is a floor date
 * (nothing older than the moment it was enabled) and a cap (a run that moves
 * more leads than a human would believe stops and says so).
 */

/** What wrote a stage move, recorded on the activity and the audit row. */
export const CALENDAR_SOURCE = "calendar";
export const ARCTIC_SOURCE = "arctic";

export interface CalendarStatusGate {
  enabled: boolean;
  /** No meeting starting before this may move a lead. */
  floor: Date | null;
  /** The most leads one run may move. */
  cap: number;
  /** What a discovery call's title contains. Blank = every meeting is one. */
  discoveryTitle: string;
}

type GateSettings = Pick<
  Settings,
  | "calendarLeadStatus"
  | "calendarLeadStatusFrom"
  | "calendarLeadStatusCap"
  | "discoveryMeetingTitle"
>;

/** Read the four knobs once, at the top of a run. */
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
 * Whether a meeting counts as a discovery call on this instance: the one rule
 * the booked move, the completed move and every rebook ask, so they can never
 * disagree about which meetings they are about.
 *
 * Blank counts every meeting, which is how it worked before this was a
 * setting: any meeting with an outside attendee Fennec can find. A phrase
 * counts only the titles that contain it, capitals and the spaces around it
 * ignored, so "Initial Call" counts "Initial Call - AI Conversation" and a
 * scoping call with the same buyer stops reading as a discovery. A meeting
 * whose title nothing records any more is not one.
 */
export function isDiscoveryMeeting(title: string | null, phrase: string): boolean {
  const wanted = phrase.trim().toLowerCase();
  return !wanted || (title ?? "").toLowerCase().includes(wanted);
}

/** Why this meeting may not move a lead. `null` means it may. */
export type MoveRefusal = "off" | "no_floor" | "before_floor" | "not_discovery" | "capped";

/**
 * `moved` is how many leads this run has already moved. Fail-closed on a
 * missing floor: a flag that is on with no floor set is a hand-edited row, and
 * the safe reading of "we do not know what is historical" is "move nothing".
 *
 * `title` is the meeting's own title. It is asked before the cap, so a run
 * that is full never logs a meeting it would not have moved anyway.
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
 * Whether a move's result is the gate turning it away rather than the lead
 * answering. The difference is what the calendar sync records: a booking the
 * gate never let it look at keeps its turn, and one it did look at — whatever
 * the lead then did, including nothing — never gets a second.
 *
 * A title that is not a discovery's keeps its turn too. Renaming the invite
 * to include the phrase, or correcting a mistyped phrase, then moves the lead
 * on the next tick instead of never.
 */
export function isRefusal(result: string): result is MoveRefusal {
  return REFUSALS.has(result);
}

/**
 * Whether a booking the ledger claimed long ago is still owed its one look.
 *
 * The timeline and the funnel are switched on independently, and the timeline
 * went first: every meeting on a rep's calendar was claimed for its stub months
 * before anybody ticked `calendar_lead_status`. Keying the stage move to that
 * claim would mean switching the flag on does nothing until somebody books a
 * NEW meeting — while the flag's own description promises the opposite, that
 * only meetings already in the past are excluded. The floor is what makes that
 * promise true, so this asks the floor and, since a meeting that is not a
 * discovery is owed nothing, the title.
 *
 * The cap is deliberately not asked here: this only decides whether the row is
 * worth reading, and the run's real cap check happens on the move itself.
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
 * "Tue 22 Sep 14:00" in the instance's business zone — the meeting's own time,
 * not the server's, because that is the time the rep put in their calendar.
 *
 * Intl does the zone shift, which is the hard part; the words are ours. Asking
 * it for `month: "short"` returns "Sept" on a newer ICU and "Sep" on an older
 * one, which would make this string depend on which Node the box happens to run.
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
  // Midnight renders as 24 in some en-GB/ICU combinations; normalise it.
  const hour = get("hour") % 24;
  const weekday = DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${weekday} ${d} ${MONTHS[m - 1]} ${pad(hour)}:${pad(get("minute"))}`;
}

/**
 * The line the lead's timeline shows. "Lead stage: contacted →
 * discovery_booked" is a slug pair a rep has to decode; six weeks later the
 * question is always "why does the funnel say this", and the answer has to be
 * one sentence naming the meeting, the person and whose calendar it came from.
 *
 * `stage` is the instance's own label for the rung — a renamed stage must not
 * read one way in the header badge and another way here.
 */
export function movedSentence(input: {
  stage: string;
  person: string;
  at: Date;
  /** The rep whose calendar it came from, when there is one to name. */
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
