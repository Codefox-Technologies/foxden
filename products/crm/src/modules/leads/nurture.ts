
import { and, eq, inArray, isNull, sql as dsql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { auditEvents, discoveryMeetings, leads, tasks } from "@/db/schema";
import { recordActivity, writeAudit } from "@/modules/activities/service";
import { completeTask, createTask, reopenTask } from "@/modules/tasks/service";
import { getSettings } from "@/modules/settings/registry";
import { isOfferedOption } from "@/modules/settings/option-lists";
import { stageLabel } from "./stage-labels";
import { STAGE_KEY } from "./stage-roles";
import { stageSql } from "./stage-sql";
import { renameLead } from "./noun";

import { isWorkingStage, LeadError, leadRefusal } from "./service";

/**
 * Park a working lead in Nurture: not now, to come back to later (Bastian's PRD
 * section 4, the next step after a missed discovery). Its own path,
 * because `advanceLeadStatus` keeps leads on the working stages. A reason is
 * required; a come-back date raises a task for the owner on that day, and the
 * lead stays in Nurture until a person moves it. Audited as a stage change, so
 * the stage history shows it. A lead already in Nurture stays as it is, and a
 * come-back date given again moves the reminder: the open come-back task is
 * done, and one is raised on the new date.
 */
export async function nurtureLead(
  tx: DbOrTx,
  input: { leadId: string; reason: string; comeBackAt?: Date | null; actorUserId: string | null },
  now = new Date(),
): Promise<void> {
  await tx.execute(dsql`SELECT id FROM leads WHERE id = ${input.leadId} FOR UPDATE`);
  const lead = (await tx.select().from(leads).where(eq(leads.id, input.leadId)).limit(1))[0];
  if (!lead) throw await leadRefusal(tx, "Lead not found");
  const already = lead.status === STAGE_KEY.parked;
  if (!already && !isWorkingStage(lead.status)) throw await leadRefusal(tx, `A ${lead.status} lead can't go to Nurture.`);
  const reason = input.reason.trim().slice(0, 2000);
  if (!reason) throw await leadRefusal(tx, "Say why this lead is going to Nurture.");
  const comeBackAt = input.comeBackAt ?? null;

  const { leadStageLabels, leadNoun } = await getSettings(tx);
  // An archived Nurture stage takes no lead (Corwin): the next steps after a miss leave it out too.
  if (!already && !(await isOfferedOption(tx, "lead_stage", STAGE_KEY.parked))) {
    throw await leadRefusal(tx, `“${stageLabel(leadStageLabels, STAGE_KEY.parked)}” is archived, so no lead is parked there.`);
  }
  if (!already) {
    await tx.update(leads).set({ status: STAGE_KEY.parked, updatedAt: now }).where(eq(leads.id, lead.id));
    await recordActivity(tx, {
      kind: "system",
      subjectType: "contact",
      subjectId: lead.contactId,
      contactId: lead.contactId,
      actorUserId: input.actorUserId,
      title: `${renameLead("Lead stage", leadNoun)}: ${stageLabel(leadStageLabels, lead.status)} → ${stageLabel(leadStageLabels, STAGE_KEY.parked)}`,
      body: reason.slice(0, 500),
      payload: { leadId: lead.id, comeBackAt: comeBackAt?.toISOString() ?? null },
    });
    await writeAudit(tx, {
      actorUserId: input.actorUserId,
      action: "lead.stage_changed",
      entityType: "lead",
      entityId: lead.id,
      before: { status: lead.status },
      after: { reason, comeBackAt: comeBackAt?.toISOString() ?? null, status: STAGE_KEY.parked },
    });
  }
  if (comeBackAt) {
    if (already) await closeComeBacks(tx, lead.contactId, input.actorUserId);
    await createTask(tx, {
      title: renameLead("Come back to this lead (Nurture)", leadNoun),
      body: reason,
      contactId: lead.contactId,
      ownerId: lead.ownerId ?? null,
      createdBy: input.actorUserId,
      dueAt: comeBackAt,
      // So booking the lead back closes it (`returnFromNurture`).
      slaKind: "nurture",
    });
  }
}

/**
 * Bring a lead in Nurture back to Discovery booked: a new discovery was booked
 * for it, by hand or from the calendar (Bastian's PRD, section 4). Its
 * own path, because `advanceLeadStatus` keeps leads on the working stages. The
 * meeting proves the booking in the milestone log, so this writes no row of
 * its own. Audited as a stage change, so the stage history shows it; a move
 * the calendar made carries its `source` there, as `advanceLeadStatus`'s
 * automatic moves do, so it is never read as the rep's own. The "Come back to
 * this lead" task is done: the lead is back. A lead not in Nurture is left
 * alone. The caller holds the lead's row lock.
 */
export async function returnFromNurture(
  tx: DbOrTx,
  input: { leadId: string; meetingId: string; actorUserId: string | null; source?: string },
  now = new Date(),
): Promise<void> {
  const [lead] = await tx.select().from(leads).where(eq(leads.id, input.leadId)).limit(1);
  if (lead?.status !== STAGE_KEY.parked) return;
  await tx.update(leads).set({ status: STAGE_KEY.meeting_booked, updatedAt: now }).where(eq(leads.id, lead.id));
  const cause = input.source ? { source: input.source } : {};
  const { leadStageLabels, leadNoun } = await getSettings(tx);
  await recordActivity(tx, {
    kind: "system",
    subjectType: "contact",
    subjectId: lead.contactId,
    contactId: lead.contactId,
    actorUserId: input.actorUserId,
    title: `${renameLead("Lead stage", leadNoun)}: ${stageLabel(leadStageLabels, STAGE_KEY.parked)} → ${stageLabel(leadStageLabels, STAGE_KEY.meeting_booked)}`,
    payload: { leadId: lead.id, meetingId: input.meetingId, ...cause },
  });
  const closedTaskIds = await closeComeBacks(tx, lead.contactId, input.actorUserId);
  // The tasks it closed go on the row, so removing the meeting as a mistake
  // opens them again (`undoReturnFromNurture`).
  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "lead.stage_changed",
    entityType: "lead",
    entityId: lead.id,
    before: { status: STAGE_KEY.parked },
    after: { ...cause, meetingId: input.meetingId, closedTaskIds, status: STAGE_KEY.meeting_booked },
  });
}

/**
 * Complete a person's open "Come back to this lead (Nurture)" tasks: the lead
 * has left Nurture (booked back, or dropped out), so the reminder has nothing
 * left to remind. Returns the tasks it closed.
 */
export async function closeComeBacks(tx: DbOrTx, contactId: string, actorUserId: string | null): Promise<string[]> {
  const open = await tx
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.contactId, contactId), eq(tasks.slaKind, "nurture"), and(isNull(tasks.completedAt),isNull(tasks.dismissedAt))));
  for (const { id } of open) await completeTask(tx, id, actorUserId);
  return open.map((t) => t.id);
}

/**
 * A meeting removed as added by mistake (`removeLeadMeeting`) takes back the
 * return from Nurture its booking made: the lead goes back to Nurture and the
 * "Come back to this lead" tasks that return closed open again, so the owner
 * still gets the reminder the rep chose. Only while nothing has moved the lead
 * since (it is still at Discovery booked) and no other meeting of its is still
 * to come or waiting for its outcome. Audited as a stage change. The caller
 * holds the lead's row lock and has deleted the meeting.
 */
export async function undoReturnFromNurture(
  tx: DbOrTx,
  input: { leadId: string; meetingId: string; actorUserId: string },
  now = new Date(),
): Promise<void> {
  const [back] = await tx
    .select({ after: auditEvents.after })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.entityType, "lead"),
        eq(auditEvents.entityId, input.leadId),
        eq(auditEvents.action, "lead.stage_changed"),
        dsql`${auditEvents.before}->>'status' = ${stageSql("parked")}`,
        dsql`${auditEvents.after}->>'meetingId' = ${input.meetingId}`,
      ),
    )
    .limit(1);
  if (!back) return;
  const [lead] = await tx.select().from(leads).where(eq(leads.id, input.leadId)).limit(1);
  if (lead?.status !== STAGE_KEY.meeting_booked) return;
  const [open] = await tx
    .select({ id: discoveryMeetings.id })
    .from(discoveryMeetings)
    .where(
      and(
        eq(discoveryMeetings.leadId, lead.id),
        isNull(discoveryMeetings.decidedAt),
        inArray(discoveryMeetings.outcome, ["upcoming", "not_recorded"]),
      ),
    )
    .limit(1);
  if (open) return;
  // Nurture archived since: the lead stays where the booking put it.
  if (!(await isOfferedOption(tx, "lead_stage", STAGE_KEY.parked))) return;
  await tx.update(leads).set({ status: STAGE_KEY.parked, updatedAt: now }).where(eq(leads.id, lead.id));
  const { leadStageLabels, leadNoun } = await getSettings(tx);
  await recordActivity(tx, {
    kind: "system",
    subjectType: "contact",
    subjectId: lead.contactId,
    contactId: lead.contactId,
    actorUserId: input.actorUserId,
    title: `${renameLead("Lead stage", leadNoun)}: ${stageLabel(leadStageLabels, STAGE_KEY.meeting_booked)} → ${stageLabel(leadStageLabels, STAGE_KEY.parked)}`,
    payload: { leadId: lead.id, meetingId: input.meetingId },
  });
  const closed = back.after?.closedTaskIds;
  const reopened = Array.isArray(closed) ? closed.filter((id): id is string => typeof id === "string") : [];
  for (const id of reopened) await reopenTask(tx, id);
  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "lead.stage_changed",
    entityType: "lead",
    entityId: lead.id,
    before: { status: STAGE_KEY.meeting_booked },
    after: { meetingId: input.meetingId, reopenedTaskIds: reopened, status: STAGE_KEY.parked },
  });
}
