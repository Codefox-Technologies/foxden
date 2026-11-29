import { shortDate } from "@codefox/shared/format";
import type { ActionItem, Meeting } from "./types";

/**
 * Arctic's instrument (den canon §8): the commitments runway on a meeting's
 * summary. A lane for the calendar's meetings, drawn in the accent colour as
 * the calendar draws them, then a lane per party with the days the summary
 * names: a day the accent's square, a deadline "before" a day an open one.
 *
 * Pure, so the page draws what this returns and the test reads the same thing.
 * `null` while no action item has a day: the card is not drawn at all.
 */

export type RunwayMark = {
  at: number;
  label: string;
  note: string;
  tone?: "plain" | "urgent" | "done";
  open?: boolean;
  fill?: "accent" | "grey";
  hue?: "green";
};

export type RunwayLane = { id: string; name: string; marks: RunwayMark[] };

export type Runway = {
  span: { start: number; end: number };
  /** The meetings lane first, then one lane per party in the order the summary names them. */
  lanes: RunwayLane[];
  /** How many action items have a day. */
  count: number;
};

const DAY = 86_400_000;

/** The calendar's meeting colour: the accent. */
export const MEETING_MARK: Pick<RunwayMark, "fill" | "hue"> = { fill: "accent" };

/** A due day is a day, not an instant: drawn at noon UTC and formatted in UTC, so no zone moves it. */
const atNoon = (day: string) => Date.parse(`${day}T12:00:00Z`);
const endOf = (day: string) => Date.parse(`${day}T23:59:59Z`);

function partyOf(a: ActionItem): { key: string; name: string } {
  const name = a.owner?.trim();
  const key = a.ownerEmail?.trim().toLowerCase() || name?.toLowerCase();
  return key ? { key, name: name || a.ownerEmail! } : { key: "", name: "No owner" };
}

/** "by 3 Nov" for a deadline, "3 Nov" for a day: the words the list and the runway share. */
export function dueWords(due: string, kind?: ActionItem["dueKind"], now = Date.now()): string {
  const day = shortDate(atNoon(due), { timeZone: "UTC", now });
  return kind === "before" ? `by ${day}` : day;
}

function itemMark(a: ActionItem & { due: string }, now: number): RunwayMark {
  const at = atNoon(a.due);
  const before = a.dueKind === "before";
  const late = !a.done && endOf(a.due) < now;
  return {
    at,
    label: a.text,
    note: `${dueWords(a.due, a.dueKind, now)}${late ? " · overdue" : a.done ? " · done" : ""}`,
    tone: a.done ? "done" : late ? "urgent" : "plain",
    ...(before ? { open: true } : {}),
  };
}

/** Invitees who are a party to the meeting: everyone on it but the viewer. */
function parties(m: Meeting, viewer: string): Set<string> {
  return new Set(
    (m.invitedAttendees ?? []).map((a) => a.email.trim().toLowerCase()).filter((e) => e && e !== viewer),
  );
}

export function commitmentsRunway(
  meeting: Meeting,
  meetings: readonly Meeting[],
  now: number,
  viewerEmail?: string | null,
): Runway | null {
  const dated = (meeting.summary?.actionItems ?? []).filter(
    (a): a is ActionItem & { due: string } => typeof a.due === "string" && Number.isFinite(atNoon(a.due)),
  );
  if (!dated.length) return null;

  const lanes = new Map<string, RunwayLane>();
  for (const a of dated) {
    const { key, name } = partyOf(a);
    const lane = lanes.get(key) ?? { id: `party:${key || "none"}`, name, marks: [] };
    lane.marks.push(itemMark(a, now));
    lanes.set(key, lane);
  }

  const held = Date.parse(meeting.startedAt);
  const dues = dated.map((a) => atNoon(a.due));
  const first = Math.min(...dues, Number.isFinite(held) ? held : now, now);
  const last = Math.max(...dues, now);
  // A week of past, so a missed deadline left of the now line has room for its name.
  const start = first - 7 * DAY;
  // At least three weeks, so a single day next week does not fill the width.
  const end = Math.max(last + 7 * DAY, start + 21 * DAY);

  // This meeting, then the calendar's coming meetings with any of the same parties.
  const viewer = viewerEmail?.trim().toLowerCase() ?? "";
  const ours = parties(meeting, viewer);
  const meetingMarks: RunwayMark[] = [];
  if (Number.isFinite(held)) {
    meetingMarks.push({
      at: held,
      label: "This meeting",
      note: shortDate(held, { now }),
      ...MEETING_MARK,
      ...(held < now ? { tone: "done" as const } : {}),
    });
  }
  if (ours.size) {
    for (const m of meetings) {
      const at = Date.parse(m.startedAt);
      if (m.id === meeting.id || m.status === "cancelled" || !(at >= now && at <= end)) continue;
      if (![...parties(m, viewer)].some((e) => ours.has(e))) continue;
      meetingMarks.push({ at, label: m.title, note: shortDate(at, { now }), ...MEETING_MARK });
    }
  }
  meetingMarks.sort((a, b) => a.at - b.at);

  return {
    span: { start, end },
    lanes: [{ id: "meetings", name: "Meetings", marks: meetingMarks }, ...lanes.values()],
    count: dated.length,
  };
}
