import { STAGE_KEY } from "@/modules/leads/stage-roles";
/**
 * The values of a discovery meeting and the rules between them (Bastian's PRD
 * of 5 October, section 4, Part B). Pure and import-free, so the Meetings box,
 * its forms and the tests read the same lists the service writes by.
 */

/** Every outcome a meeting can carry. Text in the database, so a new one needs no migration. */
export const MEETING_OUTCOMES = ["upcoming", "sat", "no_show", "rescheduled", "cancelled", "not_recorded"] as const;
export type MeetingOutcome = (typeof MEETING_OUTCOMES)[number];

/** The outcomes a person records. Upcoming is where a meeting starts; Not recorded is the sweep's. */
export const SETTABLE_OUTCOMES = ["sat", "no_show", "rescheduled", "cancelled"] as const;
export type SettableOutcome = (typeof SETTABLE_OUTCOMES)[number];

/** A miss: saving one needs a next step (it cannot be saved without one). */
export const MISSES = ["no_show", "cancelled"] as const;
export function isMiss(outcome: string): outcome is (typeof MISSES)[number] {
  return (MISSES as readonly string[]).includes(outcome);
}

/** What happens after a miss. */
export const NEXT_STEPS = ["rebook", "nurture", "drop_out"] as const;
export type NextStep = (typeof NEXT_STEPS)[number];

/** Who moved a rescheduled meeting: the prospect, or us (the seller). For information only. */
export const MOVED_BY = ["prospect", "us"] as const;
export type MovedBy = (typeof MOVED_BY)[number];

/**
 * The team's two meeting timings (PROC-18, the configuration plan's Day 6),
 * from the settings `meeting_not_recorded_hours` and `rebook_overdue_days`,
 * changed on the Meetings card's pencil: a meeting still Upcoming this long
 * after its start is shown as Not recorded (the wait for a recording to
 * arrive), and a Rebook with no new meeting this long after it was chosen is
 * "Rebook overdue".
 */
export interface MeetingTimings {
  notRecordedAfterMs: number;
  rebookOverdueMs: number;
}

/** What a fresh install gets, which is what the code held: 4 hours, 14 days. */
export const MEETING_TIMING_DEFAULTS = { meetingNotRecordedHours: 4, rebookOverdueDays: 14 } as const;

/**
 * `meeting_not_recorded_hours` read inside SQL, for a query that cannot be
 * handed it (the report catalogue's meeting rows), as `CONNECTED_TALK_SQL` reads
 * its seconds: a stored value that does not parse falls back, as a read does.
 */
export const NOT_RECORDED_HOURS_SQL = `COALESCE((SELECT CASE WHEN value ~ '^[0-9]{1,2}$' THEN value::int END FROM app_settings WHERE key = 'meeting_not_recorded_hours'), ${MEETING_TIMING_DEFAULTS.meetingNotRecordedHours})`;

export function meetingTimings(settings: { meetingNotRecordedHours: number; rebookOverdueDays: number }): MeetingTimings {
  return { notRecordedAfterMs: settings.meetingNotRecordedHours * 3_600_000, rebookOverdueMs: settings.rebookOverdueDays * 86_400_000 };
}

type MeetingFacts = {
  id: string;
  outcome: string;
  scheduledAt: Date;
  movedBy?: string | null;
  nextStep?: string | null;
  rescheduledToId?: string | null;
  decidedAt?: Date | null;
};

/**
 * Which meeting a discovery-meeting row belongs to. Every person invited has a
 * row of their own, so a meeting with three people from one company was three
 * meetings sat (Bastian: "3 meetings have sat this week when it's only
 * been 2"). Rows on one calendar event at one time are one meeting; with no
 * event, rows for one company at one time are; anything else is its own. The
 * time keeps a rescheduled invite, which keeps its event, a second meeting.
 */
export function meetingKey(m: { id: string; googleEventId: string | null; companyId: string | null; scheduledAt: Date }): string {
  const at = m.scheduledAt.getTime();
  if (m.googleEventId) return `event:${m.googleEventId}@${at}`;
  return m.companyId ? `company:${m.companyId}@${at}` : `meeting:${m.id}`;
}

/**
 * The outcome as the box shows it: a meeting nobody recorded once its time has
 * passed reads Not recorded (in red) until a person says what happened, the
 * same moment the sweep would mark it.
 */
export function shownOutcome(m: Pick<MeetingFacts, "outcome" | "scheduledAt">, now: Date, timings: MeetingTimings): MeetingOutcome {
  if (m.outcome === "upcoming" && m.scheduledAt.getTime() + timings.notRecordedAfterMs <= now.getTime()) {
    return "not_recorded";
  }
  return m.outcome as MeetingOutcome;
}

/**
 * The next step offered first when a miss is recorded on `meetingId`: Nurture
 * once this is the lead's second miss, Rebook before that ("one deliberate
 * rebook"). A miss is a no-show, a cancellation or a reschedule the prospect
 * asked for. Only misses before this meeting count (earlier in time, or the
 * meeting moved to this one), so a lead's first miss still offers Rebook once
 * a later one is missed too. A person can still choose Rebook.
 */
export function defaultNextStep(meetings: readonly MeetingFacts[], meetingId: string, nurture = true): NextStep {
  return nurture && isSecondMiss(meetings, meetingId) ? "nurture" : "rebook";
}

/** Whether a miss recorded on `meetingId` would be the lead's second (`defaultNextStep`). */
export function isSecondMiss(meetings: readonly MeetingFacts[], meetingId: string): boolean {
  const ownAt = meetings.find((m) => m.id === meetingId)?.scheduledAt.getTime() ?? Infinity;
  return meetings.some(
    (m) =>
      m.id !== meetingId &&
      (m.scheduledAt.getTime() < ownAt || m.rescheduledToId === meetingId) &&
      (isMiss(m.outcome) || (m.outcome === "rescheduled" && m.movedBy === "prospect")),
  );
}

/** The next steps on offer: Nurture only while its stage is active (Corwin). */
export const nextStepsOffered = (nurture: boolean): readonly NextStep[] => NEXT_STEPS.filter((step) => nurture || step !== "nurture");

/**
 * The latest day a meeting starting at `start` (a datetime-local value, on the
 * business clock) can have been agreed: today, or the meeting's own day once
 * it has passed. The Add form caps and defaults its agreed date to it, so a
 * meeting that already happened is not refused for being agreed after it starts.
 */
export function latestAgreedDay(start: string, today: string): string {
  const day = start.slice(0, 10);
  return day && day < today ? day : today;
}

/**
 * The meeting "When did the discovery happen?" starts on: the lead's latest
 * one that has started with no outcome recorded (Upcoming or Not recorded, and
 * not suggested Rescheduled), or none. A rep saying a few days late that it sat
 * is offered that meeting's day, so it is the one marked Sat, rather than the
 * day of the click with a second meeting beside it (PRD section 8 item 8).
 */
export function unrecordedMeeting<M extends MeetingFacts & { suggestedOutcome?: string | null }>(
  meetings: readonly M[],
  now: Date,
): M | undefined {
  return meetings
    .filter(
      (m) =>
        !m.decidedAt &&
        (m.outcome === "upcoming" || m.outcome === "not_recorded") &&
        m.suggestedOutcome !== "rescheduled" &&
        m.scheduledAt.getTime() <= now.getTime(),
    )
    .sort((a, b) => b.scheduledAt.getTime() - a.scheduledAt.getTime())[0];
}

/**
 * True when a Rebook was chosen `rebook_overdue_days` ago or more and the lead is still
 * waiting at Discovery booked with no meeting set for after the one it missed.
 * A lead nurtured, dropped, converted or sat since has had its answer, and a
 * meeting booked for later answers the Rebook whenever it was added.
 */
export function rebookOverdue(meetings: readonly MeetingFacts[], now: Date, leadStatus: string, timings: MeetingTimings): boolean {
  if (leadStatus !== STAGE_KEY.meeting_booked) return false;
  return meetings.some(
    (missed) =>
      missed.nextStep === "rebook" &&
      missed.decidedAt &&
      // A reschedule's Rebook booked its new meeting there and then.
      !missed.rescheduledToId &&
      now.getTime() - missed.decidedAt.getTime() >= timings.rebookOverdueMs &&
      !meetings.some((m) => m.id !== missed.id && m.scheduledAt.getTime() > missed.scheduledAt.getTime()),
  );
}
