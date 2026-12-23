
import { and, eq, inArray, isNull, sql as dsql, type SQL } from "drizzle-orm";
import type { Db, DbOrTx } from "@/db/client";
import { auditEvents, discoveryMeetings, leads, tasks } from "@/db/schema";
import { recordActivity, writeAudit } from "@/modules/activities/service";
import { completeTask, createTask, reopenTask } from "@/modules/tasks/service";
import { getSettings } from "@/modules/settings/registry";
import { isOfferedOption } from "@/modules/settings/option-lists";
import { linkedinSent, outboundEmail } from "@/modules/reporting/sent-emails";
import { stageLabel } from "./stage-labels";
import { STAGE_KEY } from "./stage-roles";
import { stageSql } from "./stage-sql";
import { renameLead } from "./noun";

import { isWorkingStage, leadRefusal } from "./service";

/**
 * Its own path, because `advanceLeadStatus` keeps leads on the working stages. A reason is required; a
 * come-back date raises a task for the owner, and the lead stays until a person moves it. A lead already
 * in Nurture stays, and a new come-back date replaces the open task. Audited as a stage change.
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
  // An archived Nurture stage takes no lead.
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
 * For a lead with a new discovery booked. Writes no milestone row: the meeting proves the booking. Audited
 * as a stage change, a move the calendar made with its `source`, so it is never read as the rep's own. The
 * come-back task is done. A lead not in Nurture is left alone. The caller holds the lead's row lock.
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
  // The tasks it closed go on the row, so `undoReturnFromNurture` can open them again.
  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "lead.stage_changed",
    entityType: "lead",
    entityId: lead.id,
    before: { status: STAGE_KEY.parked },
    after: { ...cause, meetingId: input.meetingId, closedTaskIds, status: STAGE_KEY.meeting_booked },
  });
}

/** The lead has left Nurture, so there is nothing left to remind. Returns the tasks it closed. */
export async function closeComeBacks(tx: DbOrTx, contactId: string, actorUserId: string | null): Promise<string[]> {
  const open = await tx
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.contactId, contactId), eq(tasks.slaKind, "nurture"), and(isNull(tasks.completedAt),isNull(tasks.dismissedAt))));
  for (const { id } of open) await completeTask(tx, id, actorUserId);
  return open.map((t) => t.id);
}

/**
 * For a meeting removed as added by mistake: the lead goes back to Nurture and the come-back tasks open
 * again. Only while the lead is still at Discovery booked and no other meeting of its is still to come or
 * waiting for its outcome. The caller holds the lead's row lock and has deleted the meeting.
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

// ── Auto-nurture (Bastian, 2026-12-23 standup) ────────────────────────────────
//
// A lead touched too many times with no reply is parked in Nurture to avoid the
// company reading as spam, comes back after a configurable period, and returns
// to the active list on its own. Everything is instance-configurable:
// nurture_auto_enabled (off by default), nurture_after_touches,
// nurture_period_months. The daily job `lead.nurture_sweep` runs both halves.

/** The lead's own come-back date, so a date that is Jan 31 + 1 month lands on a real day. */
function monthsAhead(now: Date, months: number): Date {
  const d = new Date(now);
  d.setMonth(d.getMonth() + months);
  return d;
}

/**
 * When a lead last became active: the most recent return from Nurture (either
 * path writes a `lead.stage_changed` out of the parked stage), else the lead's
 * creation. Touches before it do not count, so a returned lead gets a fresh
 * budget and is never re-parked at once.
 */
const nurtureWindowStart: SQL = dsql`COALESCE((
  SELECT max(ae.created_at) FROM audit_events ae
  WHERE ae.entity_type = 'lead' AND ae.entity_id = l.id AND ae.action = 'lead.stage_changed'
    AND ae.before->>'status' = ${stageSql("parked")}
), l.created_at)`;

/**
 * A lead's OUTBOUND touches since `since`, reusing the reporting predicates:
 * LinkedIn messages always count (Bastian), calls and emails only when
 * `outreach_channels` lists them. `contactId` and `since` are SQL so this reads
 * a batch (a lateral) and one lead alike.
 */
function touchCountExpr(contactId: SQL, since: SQL, channels: { calls: boolean; emails: boolean }): SQL {
  const parts: SQL[] = [
    dsql`(SELECT count(*) FROM activities a WHERE a.contact_id = ${contactId} AND a.occurred_at >= ${since} AND ${linkedinSent("a")})`,
  ];
  if (channels.emails) {
    parts.push(dsql`(SELECT count(*) FROM activities a WHERE a.contact_id = ${contactId} AND a.occurred_at >= ${since} AND ${outboundEmail("a")})`);
  }
  if (channels.calls) {
    parts.push(dsql`(SELECT count(*) FROM calls c WHERE c.contact_id = ${contactId} AND c.direction = 'outbound' AND c.started_at >= ${since})`);
  }
  return dsql.join(parts, dsql` + `);
}

/** Which touch channels count toward the threshold, from `outreach_channels` (LinkedIn always does). */
async function nurtureChannels(tx: DbOrTx): Promise<{ calls: boolean; emails: boolean }> {
  const { outreachChannels } = await getSettings(tx);
  return { calls: outreachChannels.includes("calls"), emails: outreachChannels.includes("emails") };
}

/**
 * One lead's outbound touches with no reply since it last became active. Used
 * by the sweep's candidate query and exposed for tests and callers that want
 * the figure for a single lead.
 */
export async function countLeadOutboundTouches(tx: DbOrTx, leadId: string): Promise<number> {
  const channels = await nurtureChannels(tx);
  const [row] = await tx.execute<{ n: number }>(dsql`
    SELECT (${touchCountExpr(dsql`l.contact_id`, dsql`w.since`, channels)})::int AS n
    FROM leads l
    CROSS JOIN LATERAL (SELECT ${nurtureWindowStart} AS since) w
    WHERE l.id = ${leadId}`);
  return Number(row?.n ?? 0);
}

/**
 * Return a lead from Nurture because its come-back date has passed (its own
 * path, not `returnFromNurture`, which is for a booked discovery): back to the
 * start stage of the active list, the move recorded with source
 * `nurture_elapsed`, and its come-back task closed. A lead no longer parked is
 * left alone. The caller opens the transaction.
 */
export async function returnFromNurtureOnSchedule(
  tx: DbOrTx,
  input: { leadId: string; actorUserId: string | null },
  now = new Date(),
): Promise<string | null> {
  await tx.execute(dsql`SELECT id FROM leads WHERE id = ${input.leadId} FOR UPDATE`);
  const [lead] = await tx.select().from(leads).where(eq(leads.id, input.leadId)).limit(1);
  if (lead?.status !== STAGE_KEY.parked) return null;
  await tx.update(leads).set({ status: STAGE_KEY.start, updatedAt: now }).where(eq(leads.id, lead.id));
  const { leadStageLabels, leadNoun } = await getSettings(tx);
  await recordActivity(tx, {
    kind: "system",
    subjectType: "contact",
    subjectId: lead.contactId,
    contactId: lead.contactId,
    actorUserId: input.actorUserId,
    title: `${renameLead("Lead stage", leadNoun)}: ${stageLabel(leadStageLabels, STAGE_KEY.parked)} → ${stageLabel(leadStageLabels, STAGE_KEY.start)}`,
    payload: { leadId: lead.id, source: "nurture_elapsed" },
  });
  const closedTaskIds = await closeComeBacks(tx, lead.contactId, input.actorUserId);
  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "lead.stage_changed",
    entityType: "lead",
    entityId: lead.id,
    before: { status: STAGE_KEY.parked },
    after: { source: "nurture_elapsed", closedTaskIds, status: STAGE_KEY.start },
  });
  return lead.id;
}

/**
 * The daily sweep (job `lead.nurture_sweep`). Each lead moves in its own
 * transaction so one failure does not abort the rest.
 *
 *  - PARK (only when `nurture_auto_enabled`): a working lead in a pre-reached
 *    stage (new or attempted) with at least `nurture_after_touches` outbound
 *    touches and no reply is parked with a come-back `nurture_period_months`
 *    ahead.
 *  - RETURN (always, so a lead parked by hand returns too): a parked lead whose
 *    open Nurture come-back task is due is returned to the active list.
 */
export async function sweepNurtureAuto(db: Db, now = new Date()): Promise<{ parked: number; returned: number }> {
  const settings = await getSettings(db);
  let parked = 0;
  let returned = 0;

  if (settings.nurtureAutoEnabled) {
    const channels = await nurtureChannels(db);
    const candidates = await db.execute<{ id: string }>(dsql`
      SELECT l.id
      FROM leads l
      CROSS JOIN LATERAL (SELECT ${nurtureWindowStart} AS since) w
      CROSS JOIN LATERAL (SELECT (${touchCountExpr(dsql`l.contact_id`, dsql`w.since`, channels)})::int AS n) t
      WHERE l.status IN (${stageSql("start")}, ${stageSql("attempted")})
        AND t.n >= ${settings.nurtureAfterTouches}`);
    for (const { id } of candidates) {
      try {
        await db.transaction((tx) =>
          nurtureLead(
            tx,
            {
              leadId: id,
              reason: `Auto-nurtured: ${settings.nurtureAfterTouches} or more outbound touches with no reply.`,
              comeBackAt: monthsAhead(now, settings.nurturePeriodMonths),
              actorUserId: null,
            },
            now,
          ),
        );
        parked += 1;
      } catch (err) {
        console.error(`[worker] lead.nurture_sweep could not park ${id}`, err);
      }
    }
  }

  const due = await db.execute<{ id: string }>(dsql`
    SELECT DISTINCT l.id
    FROM leads l
    JOIN tasks t ON t.contact_id = l.contact_id AND t.sla_kind = 'nurture'
      AND t.completed_at IS NULL AND t.dismissed_at IS NULL
      AND t.due_at IS NOT NULL AND t.due_at <= ${now.toISOString()}::timestamptz
    WHERE l.status = ${stageSql("parked")}`);
  for (const { id } of due) {
    try {
      const back = await db.transaction((tx) => returnFromNurtureOnSchedule(tx, { leadId: id, actorUserId: null }, now));
      if (back) returned += 1;
    } catch (err) {
      console.error(`[worker] lead.nurture_sweep could not return ${id}`, err);
    }
  }

  return { parked, returned };
}
