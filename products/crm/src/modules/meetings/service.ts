import { and, asc, desc, eq, gt, lt, ne, or, sql, isNull } from "drizzle-orm";
import { businessDateString, closeOfBusinessIn } from "@/common/business-days";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { contacts, discoveryMeetings, leads, pipelineMilestones, tasks, type DiscoveryMeeting } from "@/db/schema";
import { recordActivity, writeAudit } from "@/modules/activities/service";
import { CALENDAR_SYNC_SOURCES, sqlList } from "@/modules/activities/sources";
import { ARCTIC_SOURCE, CALENDAR_SOURCE, meetingWhen } from "@/modules/leads/calendar-status";
import {
  advanceLeadStatus,
  disqualifyLead,
  isWorkingStage,
  nurtureLead,
  openWorkingLead,
  returnFromNurture,
  undoReturnFromNurture,
} from "@/modules/leads/service";
import { renameLead } from "@/modules/leads/noun";
import { record, recordRecordedSat, reworkMeetingSat, voidMeetingRows } from "@/modules/milestones/service";
import { getSettings } from "@/modules/settings/registry";
import { isOfferedOption, offeredOptions, optionList } from "@/modules/settings/option-lists";
import { completeTask, createTask } from "@/modules/tasks/service";
import {
  defaultNextStep,
  isMiss,
  isSecondMiss,
  MOVED_BY,
  nextStepsOffered,
  meetingTimings,
  rebookOverdue,
  SETTABLE_OUTCOMES,
  shownOutcome,
  type MeetingOutcome,
  type MovedBy,
  type NextStep,
  type SettableOutcome,
} from "./rules";
import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { stageLabel } from "@/modules/leads/stage-labels";
import { stageSql } from "@/modules/leads/stage-sql";

/**
 * The Meetings box (Bastian's PRD of 5 October, section 4, Part B): every
 * discovery meeting a lead has had, what happened at it, and the next step
 * after a miss. A meeting row is never lost when the calendar moves or deletes
 * the invite; the activity rows stay the timeline.
 *
 * `recordDiscoveryBooking` is the one way a new discovery meeting is written,
 * whether a person adds it, the calendar syncs it, Arctic records it or a
 * backfill seeds it.
 * Meeting rows are written for test records too; the numbers leave them out
 * when they read.
 */

/** A refusal written for whoever set the outcome; the form and the agent read it as it is. */
export class MeetingError extends Error {}

/** A refusal that names the record, in this instance's word for a lead (as `leadRefusal`). */
async function meetingRefusal(tx: DbOrTx, text: string): Promise<MeetingError> {
  return new MeetingError(renameLead(text, (await getSettings(tx)).leadNoun));
}

/**
 * Lock a meeting for a change, its lead first: the order `recordDiscoveryBooking`
 * takes them in, so a calendar sync and a person's Save on the same meeting
 * cannot deadlock.
 */
async function lockMeeting(tx: DbOrTx, meetingId: string): Promise<DiscoveryMeeting> {
  const [ref] = await tx
    .select({ leadId: discoveryMeetings.leadId })
    .from(discoveryMeetings)
    .where(eq(discoveryMeetings.id, meetingId))
    .limit(1);
  if (ref?.leadId) await tx.execute(sql`SELECT id FROM leads WHERE id = ${ref.leadId} FOR UPDATE`);
  await tx.execute(sql`SELECT id FROM discovery_meetings WHERE id = ${meetingId} FOR UPDATE`);
  const [meeting] = await tx.select().from(discoveryMeetings).where(eq(discoveryMeetings.id, meetingId)).limit(1);
  if (!meeting) throw new MeetingError(`No meeting has the id ${meetingId}.`);
  return meeting;
}

/** Times are real times: the day a meeting was agreed is not in the future, nor after it starts. */
function checkAgreed(scheduledAt: Date, bookedAt: Date, now: Date): void {
  if (Number.isNaN(bookedAt.getTime())) throw new MeetingError("Give the date the meeting was agreed.");
  if (bookedAt.getTime() > now.getTime()) throw new MeetingError("The date it was agreed can't be in the future.");
  if (bookedAt.getTime() > scheduledAt.getTime()) throw new MeetingError("A meeting can't be agreed after it starts.");
}

/**
 * The sat moment the Meetings Sat report and the partner portal read is the
 * earliest sat the log proves: a lead clicked into Discovery sat was stamped
 * with the click, and its meeting marked Sat, or Arctic's recording, says when
 * it really was. `stamp` false only moves a stamp already there.
 */
async function redateSat(tx: DbOrTx, leadId: string, stamp: boolean): Promise<void> {
  await tx.execute(sql`
    UPDATE leads l SET discovery_completed_at = s.at
    FROM (
      SELECT min(happened_at) AS at FROM pipeline_milestones
      WHERE lead_id = ${leadId} AND step = 'discovery_sat' AND voided_at IS NULL
    ) s
    WHERE l.id = ${leadId} AND s.at IS NOT NULL
      AND (${stamp ? sql`l.discovery_completed_at IS NULL OR ` : sql``}s.at < l.discovery_completed_at)`);
}

/** A meeting as the box and `list_lead_meetings` show it. */
export type LeadMeeting = DiscoveryMeeting & {
  /** Upcoming once its time has passed reads Not recorded. */
  shownOutcome: MeetingOutcome;
  /** The next step offered first if this meeting is recorded as a miss. */
  nextStepDefault: NextStep;
  /** A miss recorded on it would be the lead's second. */
  secondMiss: boolean;
};

const OUTCOME_WORDS: Record<SettableOutcome, string> = {
  sat: "Sat",
  no_show: "No-show",
  rescheduled: "Rescheduled",
  cancelled: "Cancelled",
};
/** "rebook, nurture or drop_out". */
const either = (steps: readonly string[]) => `${steps.slice(0, -1).join(", ")} or ${steps.at(-1)}`;
const NEXT_STEP_WORDS: Record<NextStep, string> = { rebook: "Rebook", nurture: "Nurture", drop_out: "Drop out" };

/**
 * Write a new discovery meeting for a lead (outcome Upcoming) and the
 * discovery_booked milestone it proves, dated when the meeting was agreed.
 * Booking it closes any open "Rebook the meeting" task of the lead's.
 *
 * Given a Google event id, it finds that invite's row for this lead on the
 * invite's day first (or the lead's row with no invite on that day, which
 * takes it), so a second sync of the same invite never makes a second row.
 * Moved to another time on the same day, the row only changes its time; moved
 * to another day, the new date is a new meeting (or the one already in the box
 * for that day), and the old one, still to come, is suggested Rescheduled and
 * points at it. Moved back to the day it left, the suggestion is taken back
 * with the meetings the moves booked. A reschedule a person recorded in the
 * box is followed: the invite left on the old day makes nothing, and dragged
 * to the new day it joins the new meeting. A miss a person recorded keeps its
 * time: the invite at another time that day is a new meeting, the rebook. One
 * invite with two people from one company makes one row per lead.
 *
 * A new meeting brings a lead in Nurture back to Discovery booked (Bastian's
 * PRD, section 4), however it was booked: by hand, from the calendar,
 * or as the new date of a reschedule.
 */
export async function recordDiscoveryBooking(
  tx: DbOrTx,
  input: {
    leadId: string;
    scheduledAt: Date;
    /** When the meeting was agreed, not when this runs. */
    bookedAt: Date;
    googleEventId?: string | null;
    actorUserId: string | null;
    /**
     * A meeting known only from its having happened (Arctic's recording, or a
     * person saying when it was: `recordDiscoveryHappened`): when it was agreed
     * is not known, and its sat row fills in the booking (rule 3), so it logs none.
     */
    fromRecording?: boolean;
    /** What made a booking that has no person behind it (Arctic's recording); an invite is the calendar's. */
    source?: string;
    /** Replaying history (the milestone log's build): the booking's cycle as it stood then. */
    asOf?: Date;
    /** Replaying history: the lead's owner when the meeting was agreed. */
    ownerId?: string | null;
  },
  now = new Date(),
): Promise<{ id: string; created: boolean }> {
  // One writer per lead at a time, so two syncs of one invite cannot both insert.
  await tx.execute(sql`SELECT id FROM leads WHERE id = ${input.leadId} FOR UPDATE`);
  const [lead] = await tx
    .select({
      id: leads.id,
      status: leads.status,
      contactId: leads.contactId,
      companyId: leads.companyId,
      contactCompanyId: contacts.companyId,
    })
    .from(leads)
    .leftJoin(contacts, eq(contacts.id, leads.contactId))
    .where(eq(leads.id, input.leadId))
    .limit(1);
  if (!lead) throw await meetingRefusal(tx, `No lead has the id ${input.leadId}.`);

  // An invite seen before (`movedFrom` is the meeting it reschedules).
  let seen = false;
  let movedFrom: string | null = null;
  if (input.googleEventId) {
    // Locked, so the sweep cannot mark one Not recorded between this read and its retime.
    const rows = await tx
      .select({
        id: discoveryMeetings.id,
        scheduledAt: discoveryMeetings.scheduledAt,
        googleEventId: discoveryMeetings.googleEventId,
        outcome: discoveryMeetings.outcome,
        suggestedOutcome: discoveryMeetings.suggestedOutcome,
        rescheduledToId: discoveryMeetings.rescheduledToId,
        decidedAt: discoveryMeetings.decidedAt,
        bookedAt: discoveryMeetings.bookedAt,
      })
      .from(discoveryMeetings)
      .where(
        and(
          eq(discoveryMeetings.leadId, lead.id),
          or(eq(discoveryMeetings.googleEventId, input.googleEventId), isNull(discoveryMeetings.googleEventId)),
        ),
      )
      .orderBy(desc(discoveryMeetings.createdAt))
      .for("update");
    const day = businessDateString(input.scheduledAt);
    const onDay = (m: { scheduledAt: Date }) => businessDateString(m.scheduledAt) === day;
    const isOpen = (m: (typeof rows)[number]) =>
      !m.decidedAt && (m.outcome === "upcoming" || m.outcome === "not_recorded");
    const invite = rows.filter((m) => m.googleEventId === input.googleEventId);
    // The meeting the invite stands for: its newest row (the end of the moves
    // it made), or the new date a person rescheduled that row to in the box.
    const last = invite.find((m) => !invite.some((o) => o.id === m.rescheduledToId));
    const current =
      (last?.outcome === "rescheduled" && rows.find((m) => m.id === last.rescheduledToId && !m.googleEventId)) || last;
    // A miss a person recorded is not the invite at another time that day: the
    // invite is then the rebook, held the same day.
    const missedEarlier = (m: (typeof rows)[number]) =>
      !!m.decidedAt && isMiss(m.outcome) && m.scheduledAt.getTime() !== input.scheduledAt.getTime();
    // The invite's row, in this order: (a) one of its own on its day, whatever
    // its outcome, so an invite still on a day a person rescheduled away from
    // makes nothing; (b) one of this lead's with no invite on that day, which
    // takes it: the new date a person rescheduled to, a meeting added by hand,
    // or one from Arctic's recording before the sync saw the invite. A meeting
    // rescheduled away from that day is not it. (c) Else a new meeting.
    const free = rows.filter(
      (m) =>
        !m.googleEventId &&
        onDay(m) &&
        m.outcome !== "rescheduled" &&
        m.suggestedOutcome !== "rescheduled" &&
        !missedEarlier(m),
    );
    const own = invite.find((m) => onDay(m) && !missedEarlier(m));
    const existing = own ?? free.find((m) => m.id === current?.id) ?? free[0];
    if (existing) {
      const open = isOpen(existing);
      const retimed = open && existing.scheduledAt.getTime() !== input.scheduledAt.getTime();
      // The invite is live and not declined (only the calendar passes one),
      // so a Cancelled its decline suggested is taken back: they accepted again.
      const unCancelled = open && existing.suggestedOutcome === "cancelled";
      // Moved back to the day it left: the Rescheduled the move suggested is taken back.
      const movedBack = open && existing === own && existing.suggestedOutcome === "rescheduled";
      // Another time on the same day is a time change, not a reschedule (PRD
      // section 4). A meeting already decided keeps the time it was decided
      // at, and one the sweep marked Not recorded waits for its new time.
      if (retimed || unCancelled || movedBack || existing.googleEventId !== input.googleEventId) {
        await tx
          .update(discoveryMeetings)
          .set({
            googleEventId: input.googleEventId,
            ...(retimed ? { scheduledAt: input.scheduledAt } : {}),
            ...(retimed && existing.outcome === "not_recorded" ? { outcome: "upcoming", suggestedOutcome: null } : {}),
            ...(unCancelled ? { suggestedOutcome: null } : {}),
            ...(movedBack ? { suggestedOutcome: null, rescheduledToId: null } : {}),
            updatedAt: now,
          })
          .where(eq(discoveryMeetings.id, existing.id));
      }
      // The meetings the moves booked never happened: each goes as one removed
      // by hand does (`removeLeadMeeting`), its booked row voided. Only one the
      // calendar booked for that move, still undecided, with no reschedule a
      // person recorded pointing at it: a meeting added by hand stays.
      for (let from = movedBack ? existing : undefined; from?.rescheduledToId; ) {
        const to = rows.find((m) => m.id === from!.rescheduledToId && m.googleEventId === input.googleEventId && isOpen(m));
        if (!to || rows.some((m) => m.rescheduledToId === to.id && m.outcome === "rescheduled")) break;
        const [bookedByMove] = await tx.execute<{ id: string }>(sql`
          SELECT id FROM audit_events
          WHERE entity_type = 'discovery_meeting' AND entity_id = ${to.id}
            AND action = 'discovery_meeting.booked' AND after->>'rescheduledFrom' = ${from.id}
          LIMIT 1`);
        if (!bookedByMove) break;
        await voidMeetingRows(tx, { meetingId: to.id, by: input.actorUserId, reason: MOVED_BACK }, now);
        await tx.delete(discoveryMeetings).where(eq(discoveryMeetings.id, to.id));
        await writeAudit(tx, {
          actorUserId: input.actorUserId,
          action: "discovery_meeting.moved_back",
          entityType: "discovery_meeting",
          entityId: to.id,
          before: {
            leadId: lead.id,
            scheduledAt: to.scheduledAt.toISOString(),
            bookedAt: to.bookedAt.toISOString(),
            googleEventId: to.googleEventId,
          },
          after: { movedBackTo: existing.id },
        });
        from = to.suggestedOutcome === "rescheduled" ? to : undefined;
      }
      // Dragged onto a meeting already in the box: the one it left, still to
      // come and undecided, is suggested Rescheduled to it.
      const left = !own && current && current.id !== existing.id ? current : null;
      if (left && isOpen(left) && left.scheduledAt.getTime() > now.getTime()) {
        await tx
          .update(discoveryMeetings)
          .set({ suggestedOutcome: "rescheduled", rescheduledToId: existing.id, updatedAt: now })
          .where(eq(discoveryMeetings.id, left.id));
      }
      return { id: existing.id, created: false };
    }
    // Another day is a new meeting. Moved before it happened, the old one is
    // a reschedule: Fennec suggests Rescheduled on it, pointing at the new.
    seen = invite.length > 0;
    if (current && isOpen(current) && current.scheduledAt.getTime() > now.getTime()) movedFrom = current.id;
  }
  // An invite moved to a new day was agreed when the sync saw the move, not
  // when the invite was first made. Replaying history (`asOf`) knows when.
  const bookedAt =
    seen && !input.asOf ? new Date(Math.min(now.getTime(), input.scheduledAt.getTime())) : input.bookedAt;

  const id = newId("mtg");
  await tx.insert(discoveryMeetings).values({
    id,
    leadId: lead.id,
    contactId: lead.contactId,
    companyId: lead.companyId ?? lead.contactCompanyId,
    scheduledAt: input.scheduledAt,
    bookedAt,
    googleEventId: input.googleEventId ?? null,
    createdAt: now,
    updatedAt: now,
  });
  if (movedFrom) {
    await tx
      .update(discoveryMeetings)
      .set({ suggestedOutcome: "rescheduled", rescheduledToId: id, updatedAt: now })
      .where(eq(discoveryMeetings.id, movedFrom));
  }
  if (!input.fromRecording) {
    await record(tx, {
      step: "discovery_booked",
      happenedAt: bookedAt,
      proof: "meeting",
      proofRef: id,
      leadId: lead.id,
      asOf: input.asOf,
      ownerId: input.ownerId,
    });
  }
  // After the booking row, which counts the company as come back (`cycleFor`
  // reads the lead still in Nurture). Only the calendar passes an invite, and
  // its move is the calendar's, not the rep's whose calendar it is.
  const source = input.source ?? (input.googleEventId ? CALENDAR_SOURCE : undefined);
  // Replaying history (`asOf`) moves no lead: its status is today's, not then's.
  if (lead.status === STAGE_KEY.parked && !input.asOf) {
    await returnFromNurture(
      tx,
      {
        leadId: lead.id,
        meetingId: id,
        actorUserId: input.actorUserId,
        ...(source ? { source } : {}),
      },
      now,
    );
  }
  // "Booking the new meeting closes the task": a miss before this meeting. One
  // seeded from history leaves the task of a later miss open (`rebookOverdue`'s rule).
  const rebooks = await tx
    .select({ taskId: discoveryMeetings.rebookTaskId })
    .from(discoveryMeetings)
    .where(
      and(
        eq(discoveryMeetings.leadId, lead.id),
        eq(discoveryMeetings.nextStep, "rebook"),
        lt(discoveryMeetings.scheduledAt, input.scheduledAt),
      ),
    );
  for (const { taskId } of rebooks) if (taskId) await completeTask(tx, taskId, input.actorUserId);
  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "discovery_meeting.booked",
    entityType: "discovery_meeting",
    entityId: id,
    after: {
      leadId: lead.id,
      scheduledAt: input.scheduledAt.toISOString(),
      bookedAt: bookedAt.toISOString(),
      googleEventId: input.googleEventId ?? null,
      ...(movedFrom ? { rescheduledFrom: movedFrom } : {}),
    },
  });
  return { id, created: true };
}

/**
 * "Add meeting" on the lead page, and `add_lead_meeting`: a discovery meeting
 * a person books by hand, with the date it was agreed. A lead not yet at
 * Discovery booked moves there, dated that day, proved by this meeting; a lead
 * in Nurture comes back to it (`recordDiscoveryBooking`).
 */
export async function addLeadMeeting(
  tx: DbOrTx,
  input: { leadId: string; scheduledAt: Date; bookedAt: Date; actorUserId: string },
  now = new Date(),
): Promise<{ meetingId: string }> {
  if (Number.isNaN(input.scheduledAt.getTime())) throw new MeetingError("Give the meeting's date and time.");
  checkAgreed(input.scheduledAt, input.bookedAt, now);
  const [lead] = await tx.select({ status: leads.status }).from(leads).where(eq(leads.id, input.leadId)).limit(1);
  if (!lead) throw await meetingRefusal(tx, `No lead has the id ${input.leadId}.`);
  if (lead.status === STAGE_KEY.converted || lead.status === STAGE_KEY.disqualified) {
    throw await meetingRefusal(tx, `A ${lead.status} lead can't book a meeting.`);
  }
  const { id } = await recordDiscoveryBooking(tx, { ...input, googleEventId: null }, now);
  if (lead.status === STAGE_KEY.start || lead.status === STAGE_KEY.attempted || lead.status === STAGE_KEY.reached) {
    await advanceLeadStatus(
      tx,
      {
        leadId: input.leadId,
        to: STAGE_KEY.meeting_booked,
        actorUserId: input.actorUserId,
        evidence: { at: input.bookedAt, meetingRef: id },
      },
      now,
    );
  }
  return { meetingId: id };
}

/**
 * A discovery a person says happened, on the day they give: "Did the discovery
 * happen?" when a lead drops out at Discovery booked, and a move to Discovery
 * sat on the stage bar or over MCP (Bastian's PRD, section 4). A
 * company counts as sat only through a Sat meeting (rule 4), never a click
 * alone, so this marks one Sat: the lead's meeting on that business day (one
 * already Sat first, else the earliest still waiting for its outcome, else the
 * earliest whatever was recorded for it, since the person now says it
 * happened), never one moved to another day; else a new meeting at
 * `happenedAt`, whose agreed date nobody knows, refused when the lead already
 * has a Sat meeting on another day. The lead moves to Discovery sat, dated at
 * the meeting. Only a lead still being worked.
 */
export async function recordDiscoveryHappened(
  tx: DbOrTx,
  input: { leadId: string; happenedAt: Date; actorUserId: string },
  now = new Date(),
): Promise<{ meetingId: string }> {
  if (Number.isNaN(input.happenedAt.getTime())) throw new MeetingError("Give the date the meeting happened.");
  if (input.happenedAt.getTime() > now.getTime()) throw new MeetingError("The meeting can't have happened in the future.");
  await tx.execute(sql`SELECT id FROM leads WHERE id = ${input.leadId} FOR UPDATE`);
  const [lead] = await tx.select({ status: leads.status }).from(leads).where(eq(leads.id, input.leadId)).limit(1);
  if (!lead) throw await meetingRefusal(tx, `No lead has the id ${input.leadId}.`);
  if (!isWorkingStage(lead.status)) throw await meetingRefusal(tx, `A ${lead.status} lead can't change stage.`);
  const day = businessDateString(input.happenedAt);
  const all = await tx.select().from(discoveryMeetings).where(eq(discoveryMeetings.leadId, input.leadId));
  const onDay = all.filter(
    (m) =>
      businessDateString(m.scheduledAt) === day && m.outcome !== "rescheduled" && m.suggestedOutcome !== "rescheduled",
  );
  // Waiting for its outcome before decided, so a decision a person made on
  // another meeting that day stands.
  onDay.sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime());
  const found = onDay.find((m) => m.outcome === "sat") ?? onDay.find((m) => !m.decidedAt) ?? onDay[0];
  // A lead with a Sat meeting has had its discovery (`recordRecording`'s rule):
  // another day writes no second one, which would count as a second meeting sat.
  const sat = all.find((m) => m.outcome === "sat");
  if (!found && sat) {
    throw await meetingRefusal(
      tx,
      `This lead's meeting was already marked Sat on ${meetingWhen(sat.scheduledAt)}, and a lead has one sat meeting. ` +
        `Give that day (${businessDateString(sat.scheduledAt)}), or change that meeting's outcome in the Meetings box first.`,
    );
  }
  if (found?.outcome === "sat") {
    // Already Sat: only a lead behind Discovery sat has a move to make.
    if (lead.status !== STAGE_KEY.meeting_held) {
      await advanceLeadStatus(
        tx,
        {
          leadId: input.leadId,
          to: STAGE_KEY.meeting_held,
          actorUserId: input.actorUserId,
          evidence: { at: found.scheduledAt, meetingRef: found.id },
        },
        now,
      );
    }
    return { meetingId: found.id };
  }
  const meetingId =
    found?.id ??
    (
      await recordDiscoveryBooking(
        tx,
        {
          leadId: input.leadId,
          scheduledAt: input.happenedAt,
          bookedAt: input.happenedAt,
          actorUserId: input.actorUserId,
          fromRecording: true,
        },
        now,
      )
    ).id;
  await setMeetingOutcome(tx, { meetingId, outcome: "sat", actorUserId: input.actorUserId }, now);
  return { meetingId };
}

/**
 * Drop a lead out (disqualify it), first recording the discovery a person says
 * happened: "Did the discovery happen?" is asked at Discovery booked, and a Yes
 * with its date writes a Sat meeting (`recordDiscoveryHappened`), so the
 * company counts as sat and the stage reached reads "after discovery sat".
 * Without the date it is `disqualifyLead` as it always was. The lead page's
 * Disqualify form and `disqualify_lead` both call it.
 */
export async function dropOutLead(
  tx: DbOrTx,
  input: {
    leadId: string;
    reason?: string | null;
    reasonCode?: string | null;
    discoveryHappenedAt?: Date | null;
    actorUserId: string;
  },
  now = new Date(),
): Promise<void> {
  if (input.discoveryHappenedAt) {
    // Locked before the status is read, so a teammate's move in between cannot slip past the check.
    await tx.execute(sql`SELECT id FROM leads WHERE id = ${input.leadId} FOR UPDATE`);
    const [lead] = await tx.select({ status: leads.status }).from(leads).where(eq(leads.id, input.leadId)).limit(1);
    if (!lead) throw await meetingRefusal(tx, `No lead has the id ${input.leadId}.`);
    if (lead.status !== STAGE_KEY.meeting_booked) {
      throw await meetingRefusal(
        tx,
        // The stage in the team's words (PROC-20).
        `Whether the meeting happened is asked only of a lead at ${stageLabel((await getSettings(tx)).leadStageLabels, STAGE_KEY.meeting_booked)}. Leave the date out, ` +
          "or record the meeting in the Meetings box first.",
      );
    }
    await recordDiscoveryHappened(
      tx,
      { leadId: input.leadId, happenedAt: input.discoveryHappenedAt, actorUserId: input.actorUserId },
      now,
    );
  }
  await disqualifyLead(
    tx,
    { leadId: input.leadId, reason: input.reason, reasonCode: input.reasonCode, actorUserId: input.actorUserId },
    now,
  );
}

export interface OutcomeInput {
  meetingId: string;
  outcome: string;
  /**
   * Required for a no-show, a cancellation or a second reschedule by the
   * prospect, refused otherwise and on a converted or disqualified lead.
   */
  nextStep?: string | null;
  /** Nurture: why (required). Drop out: a note beside the reason code. */
  reason?: string | null;
  /** Drop out: one of the disqualify reasons (required). */
  reasonCode?: string | null;
  /** Nurture: the day to come back to the lead (optional). */
  comeBackAt?: Date | null;
  /** Rescheduled: the new meeting's start, and when it was agreed (default now). */
  newScheduledAt?: Date | null;
  newBookedAt?: Date | null;
  /** Rescheduled: who asked to move it. Left out, the stored one stays; null clears it. */
  movedBy?: string | null;
  actorUserId: string;
}

/**
 * Record what happened at a discovery meeting, and after a miss what happens
 * next. Anyone who can edit the lead may; changing an earlier outcome re-works
 * the meeting's milestone rows.
 *
 *  - Sat: the lead moves to Discovery sat dated at the meeting's start (a lead
 *    in Nurture comes back on the way), and the milestone log gets
 *    discovery_sat proved by this meeting.
 *  - No-show or Cancelled: the lead stays at Discovery booked, and a next step
 *    is required. Rebook raises one "Rebook the meeting" task for the owner
 *    (none when a later meeting is already booked);
 *    Nurture moves the lead to Nurture with a reason and an optional come-back
 *    date; Drop out disqualifies it with a reason.
 *  - Rescheduled: the lead stays at Discovery booked and the new date is a new
 *    Upcoming meeting. The prospect's second reschedule is a second miss and
 *    asks for the next step, also when the calendar already booked the new
 *    date: Rebook keeps the new date; Nurture or Drop out books no new
 *    meeting (one the calendar booked stays).
 *  - Sat and No-show wait until the meeting has started.
 *  - Sat changed to anything else voids the Sat row, and a lead nothing else
 *    proves sat (another meeting, a recording) goes back to Discovery booked.
 */
export async function setMeetingOutcome(
  tx: DbOrTx,
  input: OutcomeInput,
  now = new Date(),
): Promise<{ ok: true; rescheduledToId: string | null; rebookTaskId: string | null }> {
  const meeting = await lockMeeting(tx, input.meetingId);
  if (!meeting.leadId) throw await meetingRefusal(tx, "This meeting's lead was deleted, so its outcome can't change.");
  const outcome = input.outcome;
  if (!(SETTABLE_OUTCOMES as readonly string[]).includes(outcome)) {
    throw new MeetingError(`The outcome must be one of ${SETTABLE_OUTCOMES.join(", ")}.`);
  }
  const nextStep = input.nextStep || null;
  // Nurture is a next step only while its stage is active (Corwin).
  const steps = nextStepsOffered(await isOfferedOption(tx, "lead_stage", STAGE_KEY.parked));
  if (nextStep && !(steps as readonly string[]).includes(nextStep)) {
    throw new MeetingError(`The next step must be one of ${steps.join(", ")}.`);
  }
  if (input.movedBy && !(MOVED_BY as readonly string[]).includes(input.movedBy)) {
    throw new MeetingError(`Who moved it must be one of ${MOVED_BY.join(", ")}.`);
  }
  // Sat and No-show say what happened at the meeting, so it must have started.
  if ((outcome === "sat" || outcome === "no_show") && meeting.scheduledAt.getTime() > now.getTime()) {
    throw new MeetingError("This meeting hasn't started yet; mark it Sat or No-show once it has.");
  }
  // A meeting already moved keeps the new meeting it was moved to; a later date
  // is that meeting's own reschedule.
  if (outcome === "rescheduled" && meeting.rescheduledToId && input.newScheduledAt) {
    const [to] = await tx
      .select({ scheduledAt: discoveryMeetings.scheduledAt })
      .from(discoveryMeetings)
      .where(eq(discoveryMeetings.id, meeting.rescheduledToId))
      .limit(1);
    if (to && to.scheduledAt.getTime() !== input.newScheduledAt.getTime()) {
      throw new MeetingError(
        `This meeting was already moved to ${meetingWhen(to.scheduledAt)} (${meeting.rescheduledToId}). ` +
          "To move it again, reschedule that meeting.",
      );
    }
  }
  const result = { ok: true as const, rescheduledToId: meeting.rescheduledToId, rebookTaskId: meeting.rebookTaskId };
  // The same outcome and next step again changes nothing, unless it brings
  // something the save acts on: Nurture's come-back date (its task) or a new
  // answer to who moved a reschedule. A reason alone has nowhere new to go.
  const bringsNew =
    (nextStep === "nurture" && !!input.comeBackAt) ||
    (outcome === "rescheduled" && input.movedBy !== undefined && (input.movedBy || null) !== meeting.movedBy);
  if (outcome === meeting.outcome && nextStep === meeting.nextStep && !meeting.suggestedOutcome && !bringsNew) return result;

  const [lead] = await tx.select().from(leads).where(eq(leads.id, meeting.leadId)).limit(1);
  if (!lead) throw await meetingRefusal(tx, "This meeting's lead was deleted, so its outcome can't change.");
  const movedBy =
    outcome === "rescheduled" && input.movedBy !== undefined ? ((input.movedBy || null) as MovedBy | null) : meeting.movedBy;
  const reschedule = outcome === "rescheduled" && !meeting.rescheduledToId;
  // "One deliberate rebook": a second reschedule by the prospect is a second
  // miss, so it asks for the next step too, also when the calendar already
  // booked the new date (Rebook keeps it; after Nurture or Drop out the sweep
  // suggests nothing on it, the lead having moved on).
  let secondMiss = false;
  if (outcome === "rescheduled" && movedBy === "prospect") {
    const rows = await tx.select().from(discoveryMeetings).where(eq(discoveryMeetings.leadId, lead.id));
    secondMiss = isSecondMiss(rows, meeting.id);
  }
  // A converted or disqualified lead has had its decision made: a miss is
  // recorded, and takes no next step.
  const decided = lead.status === STAGE_KEY.converted || lead.status === STAGE_KEY.disqualified;
  const asksNextStep = !decided && (isMiss(outcome) || secondMiss);
  if (decided && nextStep) {
    throw await meetingRefusal(tx, `This lead is already ${lead.status}, so the outcome takes no next step. Save it without one.`);
  }
  if (asksNextStep && !nextStep) {
    throw await meetingRefusal(
      tx,
      secondMiss
        ? `This is the lead's second missed meeting: choose the next step, ${either(steps).replace("rebook", "rebook (keep the new date)")}.`
        : `Choose the next step after a no-show or a cancellation: ${either(steps)}.`,
    );
  }
  if (!asksNextStep && nextStep) {
    throw new MeetingError("Only a no-show, a cancellation or a second reschedule by the prospect takes a next step.");
  }
  if (nextStep === "drop_out" && !(input.reasonCode && (await isOfferedOption(tx, "disqualify_reason", input.reasonCode)))) {
    const keys = offeredOptions(await optionList(tx, "disqualify_reason")).map((o) => o.value);
    throw await meetingRefusal(tx, `Choose why the lead drops out: one of ${keys.join(", ")}.`);
  }
  // Nurture or Drop out after a reschedule books no new meeting.
  const bookNew = reschedule && (!nextStep || nextStep === "rebook");
  if (bookNew && (!input.newScheduledAt || Number.isNaN(input.newScheduledAt.getTime()))) {
    throw new MeetingError("Give the date and time the meeting was moved to.");
  }
  // Not given, the new date was agreed now, or by its start if that has passed.
  const newBookedAt = bookNew
    ? (input.newBookedAt ?? new Date(Math.min(now.getTime(), input.newScheduledAt!.getTime())))
    : null;
  if (bookNew) checkAgreed(input.newScheduledAt!, newBookedAt!, now);
  const wasSat = meeting.outcome === "sat";
  const isSat = outcome === "sat";

  // The milestone log first, then the stage: a move into Discovery sat names
  // this meeting, whose row is then already there.
  if (wasSat !== isSat) {
    await reworkMeetingSat(
      tx,
      {
        meetingId: meeting.id,
        leadId: lead.id,
        dealId: lead.qualifiedDealId,
        satAt: isSat ? meeting.scheduledAt : null,
        by: input.actorUserId,
      },
      now,
    );
  }
  // A Sat for a lead in Nurture (a no-show corrected, or the meeting a second
  // miss left booked) brings it back first, so it moves on to Discovery sat.
  let status = lead.status;
  if (isSat && status === STAGE_KEY.parked) {
    await returnFromNurture(tx, { leadId: lead.id, meetingId: meeting.id, actorUserId: input.actorUserId }, now);
    status = STAGE_KEY.meeting_booked;
  }
  if (isSat && isWorkingStage(status) && status !== STAGE_KEY.meeting_held) {
    await advanceLeadStatus(
      tx,
      {
        leadId: lead.id,
        to: STAGE_KEY.meeting_held,
        actorUserId: input.actorUserId,
        evidence: { at: meeting.scheduledAt, meetingRef: meeting.id },
      },
      now,
    );
  }
  if (isSat) await redateSat(tx, lead.id, true);
  if (wasSat && !isSat) {
    // Back to Discovery booked only when nothing else still proves the lead sat:
    // another meeting, an Arctic recording. This meeting's own row is voided
    // above, so the move back has no earlier mistake to void.
    const [stillSat] = await tx
      .select({ happenedAt: pipelineMilestones.happenedAt })
      .from(pipelineMilestones)
      .where(
        and(
          eq(pipelineMilestones.leadId, lead.id),
          eq(pipelineMilestones.step, "discovery_sat"),
          isNull(pipelineMilestones.voidedAt),
        ),
      )
      .orderBy(asc(pipelineMilestones.happenedAt))
      .limit(1);
    const movedBack = !stillSat && lead.status === STAGE_KEY.meeting_held;
    if (movedBack) {
      await advanceLeadStatus(
        tx,
        { leadId: lead.id, to: STAGE_KEY.meeting_booked, actorUserId: input.actorUserId, earlierMoveWasMistake: false },
        now,
      );
    }
    // The sat moment the Meetings Sat report and the partner portal read: a
    // lead moved back has none, and one stamped at this meeting takes the
    // earliest sat still proved, so a later real Sat can stamp its own.
    if (movedBack || lead.discoveryCompletedAt?.getTime() === meeting.scheduledAt.getTime()) {
      await tx
        .update(leads)
        .set({ discoveryCompletedAt: movedBack ? null : (stillSat?.happenedAt ?? null) })
        .where(eq(leads.id, lead.id));
    }
  }

  let rescheduledToId = meeting.rescheduledToId;
  if (bookNew) {
    ({ id: rescheduledToId } = await recordDiscoveryBooking(
      tx,
      {
        leadId: lead.id,
        scheduledAt: input.newScheduledAt!,
        bookedAt: newBookedAt!,
        actorUserId: input.actorUserId,
      },
      now,
    ));
  }

  // One rebook task per meeting; choosing anything else closes it.
  let rebookTaskId = meeting.rebookTaskId;
  // After a reschedule the new meeting is the rebook, so only a miss raises the task.
  if (nextStep === "rebook" && isMiss(outcome) && !rebookTaskId) {
    // Already rebooked: the invite was moved to a new date before the miss was
    // confirmed, and booking the new meeting closes the task, so none is raised
    // and one the calendar raised before is done.
    const [rebooked] = await tx
      .select({ id: discoveryMeetings.id })
      .from(discoveryMeetings)
      .where(
        and(
          eq(discoveryMeetings.leadId, lead.id),
          ne(discoveryMeetings.id, meeting.id),
          gt(discoveryMeetings.scheduledAt, meeting.scheduledAt),
          eq(discoveryMeetings.outcome, "upcoming"),
          isNull(discoveryMeetings.suggestedOutcome),
        ),
      )
      .limit(1);
    // A rebook task the calendar raised for this person before the box had
    // the meeting (a decline, the old four-hour sweep) is this task: one, not two.
    const [raised] = await tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          eq(tasks.contactId, lead.contactId),
          eq(tasks.slaKind, "rebook"),
          and(isNull(tasks.completedAt),isNull(tasks.dismissedAt)),
          sql`NOT EXISTS (SELECT 1 FROM discovery_meetings m WHERE m.rebook_task_id = ${tasks.id})`,
        ),
      )
      .limit(1);
    if (rebooked) {
      if (raised) await completeTask(tx, raised.id, input.actorUserId);
    } else {
      rebookTaskId =
        raised?.id ??
        (await createTask(tx, {
          title: "Rebook the meeting",
          body: `The meeting on ${meetingWhen(meeting.scheduledAt)} was ${outcome === "no_show" ? "a no-show" : "cancelled"}. Book a new one.`,
          contactId: lead.contactId,
          ownerId: lead.ownerId ?? null,
          createdBy: input.actorUserId,
          kind: "email",
          // Marks it as a rebook, which puts the prepared rebook message on it.
          slaKind: "rebook",
          dueAt: closeOfBusinessIn(1, now),
        }));
    }
  } else if (nextStep !== "rebook" && rebookTaskId) {
    await completeTask(tx, rebookTaskId, input.actorUserId);
  }
  if (nextStep === "nurture") {
    await nurtureLead(
      tx,
      { leadId: lead.id, reason: input.reason ?? "", comeBackAt: input.comeBackAt ?? null, actorUserId: input.actorUserId },
      now,
    );
  }
  if (nextStep === "drop_out") {
    await disqualifyLead(
      tx,
      {
        leadId: lead.id,
        reason: input.reason ?? null,
        reasonCode: input.reasonCode ?? null,
        actorUserId: input.actorUserId,
      },
      now,
    );
  }

  await tx
    .update(discoveryMeetings)
    .set({
      outcome,
      nextStep,
      suggestedOutcome: null,
      movedBy,
      rescheduledToId,
      rebookTaskId,
      decidedBy: input.actorUserId,
      decidedAt: now,
      updatedAt: now,
    })
    .where(eq(discoveryMeetings.id, meeting.id));
  const words = `${OUTCOME_WORDS[outcome as SettableOutcome]}${nextStep ? `. Next step: ${NEXT_STEP_WORDS[nextStep as NextStep]}` : ""}`;
  await recordActivity(tx, {
    kind: "system",
    subjectType: "contact",
    subjectId: lead.contactId,
    contactId: lead.contactId,
    actorUserId: input.actorUserId,
    title: `Meeting on ${meetingWhen(meeting.scheduledAt)}: ${words}.`,
    payload: { leadId: lead.id, meetingId: meeting.id, outcome, nextStep },
  });
  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "discovery_meeting.outcome_set",
    entityType: "discovery_meeting",
    entityId: meeting.id,
    before: { outcome: meeting.outcome, nextStep: meeting.nextStep, suggestedOutcome: meeting.suggestedOutcome },
    after: { outcome, nextStep, movedBy, rescheduledToId, rebookTaskId },
  });
  return { ok: true, rescheduledToId, rebookTaskId };
}

/**
 * Every discovery meeting of a lead, newest first, with the outcome as shown,
 * the next step a miss would offer first, and whether a Rebook has gone
 * `rebook_overdue_days` with no new meeting.
 */
export async function listLeadMeetings(
  db: DbOrTx,
  leadId: string,
  now = new Date(),
): Promise<{ meetings: LeadMeeting[]; rebookOverdue: boolean; nextSteps: readonly NextStep[] }> {
  const [rows, [lead], nurture, settings] = await Promise.all([
    db
      .select()
      .from(discoveryMeetings)
      .where(eq(discoveryMeetings.leadId, leadId))
      .orderBy(desc(discoveryMeetings.scheduledAt), desc(discoveryMeetings.createdAt)),
    db.select({ status: leads.status }).from(leads).where(eq(leads.id, leadId)).limit(1),
    isOfferedOption(db, "lead_stage", STAGE_KEY.parked),
    getSettings(db),
  ]);
  const timings = meetingTimings(settings);
  return {
    meetings: rows.map((m) => ({
      ...m,
      shownOutcome: shownOutcome(m, now, timings),
      nextStepDefault: defaultNextStep(rows, m.id, nurture),
      secondMiss: isSecondMiss(rows, m.id),
    })),
    rebookOverdue: rebookOverdue(rows, now, lead?.status ?? "", timings),
    nextSteps: nextStepsOffered(nurture),
  };
}

/** Why a removed meeting's rows stopped counting. */
const ADDED_BY_MISTAKE = "The meeting was added by mistake.";
/** Why the rows of a meeting an invite's move booked stopped counting once it moved back. */
const MOVED_BACK = "The invite moved back.";

/**
 * Remove a meeting added by mistake (the wrong date, the wrong lead): only one
 * still Upcoming or Not recorded, with no outcome ever recorded by a person and
 * no recorded reschedule pointing to it, since any other is history (a
 * suggested one is taken back with it). Not recorded is
 * the sweep's mark, not a decision, so a wrongly matched invite stays
 * removable after its time. The booked row it proved, and what that filled
 * in, stop counting. The lead's stage is left alone, the stage bar moves it
 * back, except that a lead the booking brought out of Nurture goes back there
 * (`undoReturnFromNurture`). Audited.
 */
export async function removeLeadMeeting(
  tx: DbOrTx,
  input: { meetingId: string; actorUserId: string },
  now = new Date(),
): Promise<{ ok: true }> {
  const meeting = await lockMeeting(tx, input.meetingId);
  if (meeting.decidedAt || (meeting.outcome !== "upcoming" && meeting.outcome !== "not_recorded")) {
    throw new MeetingError(
      "Only an upcoming or unrecorded meeting with no outcome recorded can be removed. Set its outcome instead.",
    );
  }
  const pointsHere = eq(discoveryMeetings.rescheduledToId, meeting.id);
  const [from] = await tx
    .select({ id: discoveryMeetings.id })
    .from(discoveryMeetings)
    .where(and(pointsHere, eq(discoveryMeetings.outcome, "rescheduled")))
    .limit(1);
  if (from) {
    throw new MeetingError(
      `This meeting is the new date of ${from.id}, which was rescheduled, so it can't be removed. Set its outcome instead.`,
    );
  }
  // A reschedule only suggested (an invite dragged onto the wrong day) is the
  // calendar's guess: removing its new meeting takes the suggestion back.
  await tx
    .update(discoveryMeetings)
    .set({ suggestedOutcome: null, rescheduledToId: null, updatedAt: now })
    .where(and(pointsHere, eq(discoveryMeetings.suggestedOutcome, "rescheduled")));
  await voidMeetingRows(tx, { meetingId: meeting.id, by: input.actorUserId, reason: ADDED_BY_MISTAKE }, now);
  await tx.delete(discoveryMeetings).where(eq(discoveryMeetings.id, meeting.id));
  // A booking that brought the lead out of Nurture is taken back with it.
  if (meeting.leadId) {
    await undoReturnFromNurture(tx, { leadId: meeting.leadId, meetingId: meeting.id, actorUserId: input.actorUserId }, now);
  }
  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "discovery_meeting.removed",
    entityType: "discovery_meeting",
    entityId: meeting.id,
    before: {
      leadId: meeting.leadId,
      scheduledAt: meeting.scheduledAt.toISOString(),
      bookedAt: meeting.bookedAt.toISOString(),
      googleEventId: meeting.googleEventId,
    },
  });
  return { ok: true };
}

/*
 * What Fennec fills in and what it suggests (PRD section 4): the calendar sync
 * books and moves meetings and suggests Cancelled, Arctic's recording sets Sat,
 * and the hourly sweep marks a meeting nobody recorded. A suggestion waits for
 * the lead's owner or an admin to confirm it with `setMeetingOutcome`, and the
 * next step they choose raises any task.
 */

/**
 * A discovery invite the calendar sync matched to a person, asked on every
 * tick once the gate has said it is a discovery from after the floor and the
 * booked move has had its turn: the person's lead at Discovery booked gets its
 * meeting through `recordDiscoveryBooking`, so a meeting already in the
 * calendar gets its row on the first sync and a moved invite moves it. Only
 * there, because that is where the calendar may set the stage: a lead a rep
 * moved back below it has said the booking does not count, and one that sat
 * has had its discovery. A lead in Nurture is booked too: a new invite brings
 * it back to Discovery booked, and one it already has a meeting for changes
 * nothing. A meeting a person removed from the box stays removed
 * while the invite is on that day. Returns the meeting, or null.
 */
export async function bookFromCalendar(
  tx: DbOrTx,
  input: {
    contactId: string;
    googleEventId: string;
    scheduledAt: Date;
    /** When the invite was made: the day the meeting was agreed. */
    createdAt: Date | null;
    actorUserId: string | null;
  },
  now = new Date(),
): Promise<string | null> {
  const lead = await openWorkingLead(tx, input.contactId);
  if (lead?.status !== STAGE_KEY.meeting_booked && lead?.status !== STAGE_KEY.parked) return null;
  // Removed on the invite's current day: moved to another day, it is a new
  // meeting, as a superseded old row removed leaves the live one following it.
  const removed = await tx.execute<{ at: string }>(sql`
    SELECT a.before->>'scheduledAt' AS at FROM audit_events a
    WHERE a.entity_type = 'discovery_meeting' AND a.action = 'discovery_meeting.removed'
      AND a.before->>'googleEventId' = ${input.googleEventId} AND a.before->>'leadId' = ${lead.id}`);
  const day = businessDateString(input.scheduledAt);
  if (removed.some((r) => businessDateString(new Date(r.at)) === day)) return null;
  const made = input.createdAt && !Number.isNaN(input.createdAt.getTime()) ? input.createdAt : now;
  const { id } = await recordDiscoveryBooking(
    tx,
    {
      leadId: lead.id,
      scheduledAt: input.scheduledAt,
      bookedAt: new Date(Math.min(made.getTime(), input.scheduledAt.getTime())),
      googleEventId: input.googleEventId,
      actorUserId: input.actorUserId,
    },
    now,
  );
  return id;
}

/**
 * An invite deleted in Google Calendar, or declined by one person
 * (`contactId`): Fennec suggests Cancelled on its meetings still upcoming. A
 * meeting already decided, or moved to another day, keeps what it has. Returns
 * the people the invite has a meeting for, whatever its state, so the sync
 * raises no rebook task of its own beside the box.
 */
export async function suggestCancelled(
  tx: DbOrTx,
  input: { googleEventId: string; contactId?: string },
  now = new Date(),
): Promise<Set<string>> {
  const invite = and(
    eq(discoveryMeetings.googleEventId, input.googleEventId),
    input.contactId ? eq(discoveryMeetings.contactId, input.contactId) : undefined,
  );
  await tx
    .update(discoveryMeetings)
    .set({ suggestedOutcome: "cancelled", updatedAt: now })
    .where(
      and(
        invite,
        eq(discoveryMeetings.outcome, "upcoming"),
        isNull(discoveryMeetings.decidedAt),
        isNull(discoveryMeetings.suggestedOutcome),
      ),
    );
  const rows = await tx.select({ contactId: discoveryMeetings.contactId }).from(discoveryMeetings).where(invite);
  return new Set(rows.flatMap((r) => (r.contactId ? [r.contactId] : [])));
}

/**
 * Arctic recorded a discovery with this lead's person (`moveLeadForMeeting`'s
 * gate said it was one): Fennec sets Sat itself, not a suggestion. The meeting
 * is the lead's on the recording's day still waiting for an outcome, nearest
 * its start, or a new one at the recording's start for a lead still being
 * worked (or in Nurture) that has none that day and no Sat meeting yet. A
 * meeting only suggested Rescheduled is still waiting: held on its own day
 * after all, it is the one. Either way a lead in Nurture comes back to
 * Discovery booked, as Arctic's move (`source: "arctic"`), so it can move on
 * to Discovery sat. A meeting a person already decided keeps what they said,
 * and the recording's own milestone row still proves the sat; a miss they
 * recorded more than half an hour before the recording was an earlier
 * meeting, so the recording (the rebook, held the same day) gets one of its own.
 * The recording's sat row (`recordRecordedSat`) counts with the booking of the
 * meeting it shows sat, the one it marks or the one a person decided that day.
 * A sat stamp a click left later than the recording moves to its start.
 * Returns the meeting, or null.
 */
export async function recordRecording(
  tx: DbOrTx,
  input: { leadId: string; recordingId: string; at: Date },
  now = new Date(),
): Promise<string | null> {
  await tx.execute(sql`SELECT id FROM leads WHERE id = ${input.leadId} FOR UPDATE`);
  const [lead] = await tx
    .select({ status: leads.status, contactId: leads.contactId })
    .from(leads)
    .where(eq(leads.id, input.leadId))
    .limit(1);
  if (!lead) return null;
  const rows = await tx.select().from(discoveryMeetings).where(eq(discoveryMeetings.leadId, input.leadId));
  const done = rows.find((m) => m.recallMeetingId === input.recordingId);
  if (done) return done.id;
  const day = businessDateString(input.at);
  // Only a reschedule a person recorded was not held on its day.
  const sameDay = rows.filter((m) => m.outcome !== "rescheduled" && businessDateString(m.scheduledAt) === day);
  const nearest = (a: DiscoveryMeeting, b: DiscoveryMeeting) =>
    Math.abs(a.scheduledAt.getTime() - input.at.getTime()) - Math.abs(b.scheduledAt.getTime() - input.at.getTime());
  const open = sameDay.filter((m) => !m.decidedAt).sort(nearest)[0];
  // A miss decided more than half an hour before the recording (the sweep's
  // "near its start") is an earlier meeting; any other decided that day is
  // this one, and keeps what the person said.
  const earlierMiss = (m: DiscoveryMeeting) =>
    !!m.decidedAt && isMiss(m.outcome) && m.scheduledAt.getTime() < input.at.getTime() - 30 * 60_000;
  const kept = open ? undefined : sameDay.filter((m) => !earlierMiss(m)).sort(nearest)[0];
  // First, while the lead is where the recording found it.
  await recordRecordedSat(tx, {
    contactId: lead.contactId,
    leadId: input.leadId,
    recordingId: input.recordingId,
    at: input.at,
    meetingId: (open ?? kept)?.id,
  });
  let meeting: Pick<DiscoveryMeeting, "id" | "outcome" | "suggestedOutcome"> | undefined = open;
  if (!meeting) {
    // A lead with a Sat meeting has had its discovery (as `bookFromCalendar`
    // reads it): a later recorded call is not a second one.
    if (kept || rows.some((m) => m.outcome === "sat")) return null;
    // A lead in Nurture too: the new meeting brings it back to Discovery booked.
    if (!isWorkingStage(lead.status) && lead.status !== STAGE_KEY.parked) return null;
    const { id } = await recordDiscoveryBooking(
      tx,
      {
        leadId: input.leadId,
        scheduledAt: input.at,
        bookedAt: input.at,
        actorUserId: null,
        fromRecording: true,
        source: ARCTIC_SOURCE,
      },
      now,
    );
    meeting = { id, outcome: "upcoming", suggestedOutcome: null };
  }
  await tx
    .update(discoveryMeetings)
    .set({ outcome: "sat", suggestedOutcome: null, recallMeetingId: input.recordingId, decidedAt: now, updatedAt: now })
    .where(eq(discoveryMeetings.id, meeting.id));
  // A lead in Nurture whose booked meeting this shows sat comes back, so the
  // move that follows (`moveLeadForMeeting`) takes it on to Discovery sat.
  await returnFromNurture(
    tx,
    { leadId: input.leadId, meetingId: meeting.id, actorUserId: null, source: ARCTIC_SOURCE },
    now,
  );
  await redateSat(tx, input.leadId, false);
  await writeAudit(tx, {
    actorUserId: null,
    action: "discovery_meeting.outcome_set",
    entityType: "discovery_meeting",
    entityId: meeting.id,
    before: { outcome: meeting.outcome, suggestedOutcome: meeting.suggestedOutcome },
    after: { outcome: "sat", recallMeetingId: input.recordingId, source: "arctic" },
  });
  return meeting.id;
}

/**
 * The hourly sweep (job `lead.rebook_sweep`): a discovery meeting still
 * Upcoming `meeting_not_recorded_hours` after its start, with no suggestion waiting, becomes Not
 * recorded, and Fennec suggests No-show. It raises no task: the next step a
 * person chooses does, and rebook tasks the sweep raised before stay open.
 * Nothing is suggested when the meeting may have happened: a meeting logged
 * for the person within half an hour of its start (Arctic's recording, or one
 * a rep logged), or a lead no longer at Discovery booked (clicked into
 * Discovery sat, converted), whose No-show would ask a next step of a lead
 * that has moved on. The old sweep chased only Discovery booked too.
 */
export async function sweepNotRecorded(db: DbOrTx, now = new Date()): Promise<{ marked: number; suggested: number }> {
  const before = new Date(now.getTime() - meetingTimings(await getSettings(db)).notRecordedAfterMs).toISOString();
  const rows = await db.execute<{ suggested: string | null }>(sql`
    UPDATE discovery_meetings m SET
      outcome = 'not_recorded',
      updated_at = ${now.toISOString()}::timestamptz,
      suggested_outcome = CASE WHEN NOT EXISTS (
        SELECT 1 FROM leads l WHERE l.id = m.lead_id AND l.status = ${stageSql("meeting_booked")}
      ) OR EXISTS (
        SELECT 1 FROM activities a
        WHERE a.contact_id = m.contact_id AND a.kind = 'meeting'
          AND COALESCE(a.payload->>'source', '') NOT IN (${sql.raw(sqlList(CALENDAR_SYNC_SOURCES))})
          AND abs(extract(epoch from (a.occurred_at - m.scheduled_at))) < 1800
      ) THEN NULL ELSE 'no_show' END
    WHERE m.outcome = 'upcoming' AND m.suggested_outcome IS NULL AND m.decided_at IS NULL
      AND m.lead_id IS NOT NULL AND m.scheduled_at <= ${before}::timestamptz
    RETURNING m.suggested_outcome AS suggested`);
  return { marked: rows.length, suggested: rows.filter((r) => r.suggested).length };
}
