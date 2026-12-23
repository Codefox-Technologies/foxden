import { STAGE_KEY } from "@/modules/leads/stage-roles";
/** Pure and import-free, so the Meetings box and its forms read the lists the service writes by. */

/** Text in the database, so a new one needs no migration. */
export const MEETING_OUTCOMES = ["upcoming", "sat", "no_show", "rescheduled", "cancelled", "not_recorded"] as const;
export type MeetingOutcome = (typeof MEETING_OUTCOMES)[number];

/** Upcoming is where a meeting starts; Not recorded is the sweep's. */
export const SETTABLE_OUTCOMES = ["sat", "no_show", "rescheduled", "cancelled"] as const;
export type SettableOutcome = (typeof SETTABLE_OUTCOMES)[number];

/** A miss cannot be saved without a next step. */
export const MISSES = ["no_show", "cancelled"] as const;
export function isMiss(outcome: string): outcome is (typeof MISSES)[number] {
  return (MISSES as readonly string[]).includes(outcome);
}

/** What happens after a miss. */
export const NEXT_STEPS = ["rebook", "nurture", "drop_out"] as const;
export type NextStep = (typeof NEXT_STEPS)[number];

/** The prospect, or us (the seller). For information only. */
export const MOVED_BY = ["prospect", "us"] as const;
export type MovedBy = (typeof MOVED_BY)[number];

/**
 * From `meeting_not_recorded_hours` and `rebook_overdue_days`: a meeting still Upcoming this long after
 * its start is shown as Not recorded, and a Rebook with no new meeting this long after it was chosen is
 * "Rebook overdue".
 */
export interface MeetingTimings {
  notRecordedAfterMs: number;
  rebookOverdueMs: number;
}

/** What a fresh install gets: 4 hours, 14 days. */
export const MEETING_TIMING_DEFAULTS = { meetingNotRecordedHours: 4, rebookOverdueDays: 14 } as const;

/** Read inside SQL, for a query that cannot be handed it. A stored value that does not parse falls back. */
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
 * Every person invited has a row of their own, so rows on one calendar event at one time are one meeting;
 * with no event, rows for one company at one time are. The time keeps a rescheduled invite, which keeps
 * its event, a second meeting.
 */
export function meetingKey(m: { id: string; googleEventId: string | null; companyId: string | null; scheduledAt: Date }): string {
  const at = m.scheduledAt.getTime();
  if (m.googleEventId) return `event:${m.googleEventId}@${at}`;
  return m.companyId ? `company:${m.companyId}@${at}` : `meeting:${m.id}`;
}

/**
 * A meeting nobody recorded reads Not recorded once its time has passed, the same moment the sweep would
 * mark it.
 */
export function shownOutcome(m: Pick<MeetingFacts, "outcome" | "scheduledAt">, now: Date, timings: MeetingTimings): MeetingOutcome {
  if (m.outcome === "upcoming" && m.scheduledAt.getTime() + timings.notRecordedAfterMs <= now.getTime()) {
    return "not_recorded";
  }
  return m.outcome as MeetingOutcome;
}

/**
 * Nurture once this is the lead's second miss, Rebook before that. A miss is a no-show, a cancellation or
 * a reschedule the prospect asked for. Only misses before this meeting count (earlier in time, or the
 * meeting moved to this one).
 */
export function defaultNextStep(meetings: readonly MeetingFacts[], meetingId: string, nurture = true): NextStep {
  return nurture && isSecondMiss(meetings, meetingId) ? "nurture" : "rebook";
}

export function isSecondMiss(meetings: readonly MeetingFacts[], meetingId: string): boolean {
  const ownAt = meetings.find((m) => m.id === meetingId)?.scheduledAt.getTime() ?? Infinity;
  return meetings.some(
    (m) =>
      m.id !== meetingId &&
      (m.scheduledAt.getTime() < ownAt || m.rescheduledToId === meetingId) &&
      (isMiss(m.outcome) || (m.outcome === "rescheduled" && m.movedBy === "prospect")),
  );
}

/** Nurture only while its stage is active. */
export const nextStepsOffered = (nurture: boolean): readonly NextStep[] => NEXT_STEPS.filter((step) => nurture || step !== "nurture");

/**
 * Today, or the meeting's own day once it has passed, so a meeting that already happened is not refused
 * for being agreed after it starts. `start` is a datetime-local value on the business clock.
 */
export function latestAgreedDay(start: string, today: string): string {
  const day = start.slice(0, 10);
  return day && day < today ? day : today;
}

/**
 * The lead's latest one that has started with no outcome recorded (and not suggested Rescheduled), or
 * none, so a late "it sat" marks that meeting rather than making a second one.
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
 * A Rebook chosen `rebook_overdue_days` ago or more, the lead still at Discovery booked, and no meeting
 * set for after the one it missed.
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
