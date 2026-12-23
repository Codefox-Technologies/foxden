import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { normalizeEmail } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import {
  activities,
  auditEvents,
  calls,
  contacts,
  googleConnections,
  googleSyncedItems,
  leads,
  microsoftConnections,
  pipelineMilestones,
} from "@/db/schema";
import { isMailImport, isMailSource, MAIL_SOURCES, sqlList } from "@/modules/activities/sources";
import { mailDirection } from "@/modules/integrations/google/draft-retraction";
import { record, voidWithFillIns } from "@/modules/milestones/service";
import { getSettings } from "@/modules/settings/registry";
import { callOutcomeRoles, isOfferedOption } from "@/modules/settings/option-lists";
import { isTestLead } from "@/modules/test-records/service";
import { isAttemptOutcome, isConnectedCall } from "./call-outcomes";
import { teamSenders } from "./outreach";
import { advanceLeadStatus } from "./service";
import { stageLabel } from "./stage-labels";
import { STAGE_KEY } from "./stage-roles";
import { stageSql } from "./stage-sql";

/**
 * Each check plans first and writes only with `--apply`, in one transaction; a second run finds nothing.
 * Scripts: `scripts/backfill-email-direction.ts` and `scripts/check-contacted-leads.ts`.
 */

interface DirectionFill {
  activityId: string;
  title: string;
  occurredAt: Date;
  sender: string | null;
  mailbox: string | null;
  /** Null when the note has no sender: left as it is. */
  direction: "inbound" | "outbound" | null;
}

/**
 * By the rule the sync writes by (`mailDirection`): whatever anyone on the team sent is outbound.
 * `autoReply` is not filled in, because a past message's headers were never kept.
 */
export async function planDirectionBackfill(tx: DbOrTx): Promise<DirectionFill[]> {
  const rows = await tx
    .select({
      activityId: activities.id,
      title: activities.title,
      occurredAt: activities.occurredAt,
      participants: activities.participants,
      // Of the provider that wrote the note: one person may have both.
      mailbox: sql<string | null>`CASE WHEN ${activities.payload}->>'source' LIKE 'outlook-%'
        THEN ${microsoftConnections.accountEmail} ELSE ${googleConnections.accountEmail} END`,
    })
    .from(googleSyncedItems)
    .innerJoin(activities, eq(activities.id, googleSyncedItems.activityId))
    .leftJoin(googleConnections, eq(googleConnections.userId, googleSyncedItems.userId))
    .leftJoin(microsoftConnections, eq(microsoftConnections.userId, googleSyncedItems.userId))
    .where(
      and(
        eq(googleSyncedItems.itemKind, "email"),
        sql`${activities.payload}->>'source' IN (${sql.raw(sqlList(MAIL_SOURCES))})`,
        sql`${activities.payload}->>'direction' IS NULL`,
      ),
    )
    .orderBy(activities.occurredAt, activities.id);
  const team = await teamSenders(tx);
  return rows.map((r) => {
    const sender = r.participants?.[0] ?? null;
    return {
      activityId: r.activityId,
      title: r.title,
      occurredAt: r.occurredAt,
      sender,
      mailbox: r.mailbox,
      direction: mailDirection(sender, r.mailbox, team),
    };
  });
}

export async function applyDirectionBackfill(tx: DbOrTx, fills: readonly DirectionFill[]): Promise<number> {
  let written = 0;
  for (const way of ["inbound", "outbound"] as const) {
    const ids = fills.filter((f) => f.direction === way).map((f) => f.activityId);
    if (ids.length === 0) continue;
    const done = await tx
      .update(activities)
      .set({ payload: sql`COALESCE(${activities.payload}, '{}'::jsonb) || jsonb_build_object('direction', ${way}::text)` })
      .where(and(inArray(activities.id, ids), sql`${activities.payload}->>'direction' IS NULL`))
      .returning({ id: activities.id });
    written += done.length;
  }
  return written;
}

export type ContactedVerdict =
  /** A connected call or a reply: it stays. */
  | "keep"
  /** Outbound attempts only: it moves back to Outreach attempted once approved. */
  | "move"
  /**
   * A person has to read its records: it once reached Discovery booked or later, or a note may hold a
   * conversation the check cannot read (a LinkedIn note with no direction, a WhatsApp note).
   */
  | "look"
  /** It stays, and is listed for a person to look at. */
  | "nothing_found";

interface ContactedCheckRow {
  leadId: string;
  name: string;
  verdict: ContactedVerdict;
  /** In words, then the lead's evidence with its kind and date. */
  why: string;
  /** For `move`: the earliest attempt, which proves Outreach attempted in the milestone log. */
  firstAttempt: { proof: "call" | "email" | "manual"; ref: string; at: Date } | null;
  /**
   * Set when the lead's latest move into Contacted was a call's; null when a person, a message or nothing on
   * record put it there (`scripts/correct-call-contacted.ts` leaves those).
   */
  movedByCall: { callId: string; talkTimeSec: number | null } | null;
}

interface Evidence {
  label: string;
  at: Date;
  ref: string;
  /** A connected call, or a reply they wrote. */
  reply?: boolean;
  attempt?: "call" | "email" | "manual";
  /** May record a conversation the check cannot read: a person decides. */
  unclear?: boolean;
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/**
 * A connected call, a reply from their own address that was not automatic, or a LinkedIn reply keeps the
 * lead at Contacted. Otherwise an outbound attempt lists it to move back to Outreach attempted; with
 * neither it stays. One that once went further, or has a note the check cannot read, is listed for a
 * person. Run the direction backfill first, or older emails do not count as attempts.
 */
export async function planContactedCheck(tx: DbOrTx, opts: { leadIds?: readonly string[] } = {}): Promise<ContactedCheckRow[]> {
  const [{ connectedCallSeconds }, roles] = await Promise.all([getSettings(tx), callOutcomeRoles(tx)]);
  const people = await tx
    .select({
      leadId: leads.id,
      contactId: leads.contactId,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
      isTest: sql<boolean>`${isTestLead(leads.id)}`,
    })
    .from(leads)
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .where(and(eq(leads.status, STAGE_KEY.reached), opts.leadIds ? inArray(leads.id, [...opts.leadIds]) : undefined))
    .orderBy(leads.createdAt, leads.id);
  if (people.length === 0) return [];
  const leadIds = people.map((p) => p.leadId);
  const contactIds = [...new Set(people.map((p) => p.contactId))];

  const callRows = await tx
    .select({
      id: calls.id,
      contactId: calls.contactId,
      direction: calls.direction,
      outcome: calls.outcome,
      talkTimeSec: calls.talkTimeSec,
      startedAt: calls.startedAt,
      // What `isConnectedCall` needs to tell a pickup from a person's outcome.
      outcomeByHand: calls.outcomeByHand,
    })
    .from(calls)
    .where(inArray(calls.contactId, contactIds));
  const messageRows = await tx
    .select({
      id: activities.id,
      contactId: activities.contactId,
      kind: activities.kind,
      payload: activities.payload,
      participants: activities.participants,
      occurredAt: activities.occurredAt,
    })
    .from(activities)
    .where(and(inArray(activities.contactId, contactIds), inArray(activities.kind, ["email_sent", "note"])));
  // Its Contacted move may be all that is left of a real booking, so a person reads it before anything
  // moves.
  const furtherRows = await tx
    .select({ leadId: auditEvents.entityId })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.entityType, "lead"),
        inArray(auditEvents.entityId, leadIds),
        sql`${auditEvents.after}->>'status' IN (${stageSql("meeting_booked")}, ${stageSql("meeting_held")})`,
      ),
    )
    .union(
      tx
        .select({ leadId: sql<string>`${pipelineMilestones.leadId}` })
        .from(pipelineMilestones)
        .where(
          and(
            inArray(pipelineMilestones.leadId, leadIds),
            isNull(pipelineMilestones.voidedAt),
            notInArray(pipelineMilestones.step, ["outreach_attempted", "contacted"]),
          ),
        ),
    );
  const wentFurther = new Set(furtherRows.map((r) => r.leadId));
  // Newest first, so the first seen wins.
  const moves = await tx
    .select({ leadId: auditEvents.entityId, after: auditEvents.after })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.action, "lead.stage_changed"),
        eq(auditEvents.entityType, "lead"),
        inArray(auditEvents.entityId, leadIds),
        sql`${auditEvents.after}->>'status' = ${stageSql("reached")}`,
      ),
    )
    .orderBy(sql`${auditEvents.createdAt} DESC`, sql`${auditEvents.id} DESC`);
  const lastMove = new Map<string, Record<string, unknown> | null>();
  for (const m of moves) if (!lastMove.has(m.leadId)) lastMove.set(m.leadId, m.after);
  const callSeconds = new Map(callRows.map((c) => [c.id, c.talkTimeSec]));

  return people.map((p) => {
    // Marked, so the person approving the list can pass over test records.
    const named = `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim() || p.email || p.leadId;
    const name = p.isTest ? `${named} (test record)` : named;
    const own = normalizeEmail(p.email);
    const evidence: Evidence[] = [
      ...callRows
        .filter((c) => c.contactId === p.contactId)
        .map((c) => ({
          label: `${c.direction} call, ${c.outcome ?? "no outcome"}, ${c.talkTimeSec} s`,
          at: c.startedAt,
          ref: c.id,
          reply: isConnectedCall(c, connectedCallSeconds, roles),
          attempt: c.direction === "outbound" && isAttemptOutcome(c.outcome, roles) ? ("call" as const) : undefined,
        })),
      ...messageRows.filter((m) => m.contactId === p.contactId).map((m) => readMessage(m, own)),
    ].sort((a, b) => a.at.getTime() - b.at.getTime() || a.ref.localeCompare(b.ref));
    const listed = evidence.map((e) => `${e.label} ${day(e.at)}`).join("; ");
    const last = lastMove.get(p.leadId);
    const byCall =
      last?.proof === "call" && typeof last.proofRef === "string"
        ? { callId: last.proofRef, talkTimeSec: callSeconds.get(last.proofRef) ?? null }
        : null;
    const row = (verdict: ContactedVerdict, reason: string, first: Evidence | null = null): ContactedCheckRow => ({
      leadId: p.leadId,
      name,
      verdict,
      why: listed ? `${reason}: ${listed}` : reason,
      firstAttempt: first?.attempt ? { proof: first.attempt, ref: first.ref, at: first.at } : null,
      movedByCall: byCall,
    });

    const conversation = evidence.find((e) => e.reply);
    if (conversation) return row("keep", `${conversation.label} on ${day(conversation.at)}`);
    if (wentFurther.has(p.leadId)) return row("look", "reached Discovery booked or later before");
    const unclear = evidence.find((e) => e.unclear);
    if (unclear) return row("look", `a ${unclear.label} may record a conversation`);
    const attempts = evidence.filter((e) => e.attempt);
    if (attempts.length > 0) {
      return row("move", `${attempts.length} outbound attempt(s), no conversation`, attempts[0]);
    }
    return row("nothing_found", evidence.length ? "no attempt and no conversation" : "no calls or messages");
  });
}

function readMessage(
  m: { id: string; kind: string; payload: Record<string, unknown> | null; participants: string[] | null; occurredAt: Date },
  own: string | null,
): Evidence {
  const payload = m.payload ?? {};
  const base = { at: m.occurredAt, ref: m.id };
  if (m.kind === "email_sent") return { ...base, label: "email sent", attempt: "email" };
  if (payload.channel === "linkedin") {
    if (payload.direction === "reply") return { ...base, label: "LinkedIn reply", reply: true };
    if (payload.direction === "sent") return { ...base, label: "LinkedIn message", attempt: "manual" };
    return { ...base, label: "LinkedIn note with no direction", unclear: true };
  }
  if (payload.channel === "whatsapp") return { ...base, label: "WhatsApp note", unclear: true };
  if (isMailSource(payload.source)) {
    const how = isMailImport(payload.source) ? "imported" : "synced";
    const fromThem = own !== null && normalizeEmail(m.participants?.[0]) === own;
    if (fromThem && payload.autoReply !== true) return { ...base, label: `${how} email from them`, reply: true };
    if (payload.direction === "outbound") return { ...base, label: `${how} email out`, attempt: "email" };
    return { ...base, label: fromThem ? `${how} automatic reply` : `${how} email in` };
  }
  return { ...base, label: "note" };
}

/**
 * Only an approved lead that the check, run again now, still lists to move; the rest are returned in
 * `skipped`. The move does not answer "was the earlier move a mistake?", since a Yes voids every forward
 * move it undoes. The lead's own Contacted rows are voided instead, with what they filled in, and the
 * earliest attempt is recorded as proof.
 */
export async function applyContactedCheck(
  tx: DbOrTx,
  rows: readonly ContactedCheckRow[],
  approved: ReadonlySet<string>,
  now = new Date(),
  /** The Contacted check's own words when left out. */
  because?: (row: ContactedCheckRow, attemptedLabel: string) => { title: string; source: string; cause: string },
): Promise<{ moved: string[]; skipped: string[] }> {
  const { leadStageLabels } = await getSettings(tx);
  const moved: string[] = [];
  // Outreach attempted archived: there is nowhere to move them back to.
  const attempted = await isOfferedOption(tx, "lead_stage", STAGE_KEY.attempted);
  for (const row of rows) {
    if (!attempted) break;
    if (!approved.has(row.leadId) || row.verdict !== "move" || !row.firstAttempt) continue;
    const [still] = await tx
      .select({ id: leads.id })
      .from(leads)
      .where(and(eq(leads.id, row.leadId), eq(leads.status, STAGE_KEY.reached)))
      .limit(1);
    if (!still) continue;
    const label = stageLabel(leadStageLabels, STAGE_KEY.attempted);
    const why = because?.(row, label) ?? {
      title: `Moved to ${label}: the Contacted check found outbound attempts and no conversation.`,
      source: "contacted-check",
      cause: "Contacted check",
    };
    await advanceLeadStatus(
      tx,
      {
        leadId: row.leadId,
        to: STAGE_KEY.attempted,
        actorUserId: null,
        because: { title: why.title, source: why.source, payload: { cause: why.cause } },
      },
      now,
    );
    await voidWithFillIns(
      tx,
      and(eq(pipelineMilestones.leadId, row.leadId), eq(pipelineMilestones.step, "contacted"))!,
      null,
      because ? why.title : "Contacted check: outbound attempts only, no conversation.",
      now,
    );
    await record(tx, {
      step: "outreach_attempted",
      happenedAt: row.firstAttempt.at,
      proof: row.firstAttempt.proof,
      proofRef: row.firstAttempt.ref,
      leadId: row.leadId,
    });
    moved.push(row.leadId);
  }
  return { moved, skipped: [...approved].filter((id) => !moved.includes(id)) };
}

export interface CallContactedRow {
  leadId: string;
  name: string;
  status: string;
  callId: string;
  talkTimeSec: number | null;
  why: string;
}

/**
 * Applies the talk-time rule to leads already at Contacted by a call's move: those the check now finds no
 * conversation for move back, audited with the source `call-rule`. Left alone and listed: `byHand` (a
 * person, a message or nothing on record put it there), `look` (a person has to read it) and `past` (moved
 * on since). Writes only with `apply`.
 */
export async function correctCallContacted(
  tx: DbOrTx,
  opts: { apply: boolean; now?: Date; leadIds?: readonly string[] },
): Promise<{ moved: CallContactedRow[]; byHand: CallContactedRow[]; look: CallContactedRow[]; past: CallContactedRow[] }> {
  const now = opts.now ?? new Date();
  const [{ connectedCallSeconds }, roles] = await Promise.all([getSettings(tx), callOutcomeRoles(tx)]);
  const rows = await planContactedCheck(tx, { leadIds: opts.leadIds });
  const as = (r: ContactedCheckRow): CallContactedRow => ({
    leadId: r.leadId,
    name: r.name,
    status: STAGE_KEY.reached,
    callId: r.movedByCall?.callId ?? "",
    talkTimeSec: r.movedByCall?.talkTimeSec ?? null,
    why: r.why,
  });
  const toMove = rows.filter((r) => r.verdict === "move" && r.movedByCall);
  const byHand = rows.filter((r) => r.verdict === "move" && !r.movedByCall).map(as);
  const look = rows.filter((r) => r.verdict === "look" && r.movedByCall).map(as);

  // Each lead's latest call move into Contacted, on a call that is no conversation now.
  const later = await tx.execute<{
    lead_id: string; status: string; first_name: string | null; last_name: string | null; email: string | null;
    call_id: string; outcome: string | null; talk_time_sec: number; outcome_by_hand: boolean;
  }>(sql`
    SELECT DISTINCT ON (a.entity_id) a.entity_id AS lead_id, l.status, ct.first_name, ct.last_name, ct.email,
           c.id AS call_id, c.outcome, c.talk_time_sec, c.outcome_by_hand
    FROM audit_events a
    JOIN leads l ON l.id = a.entity_id
    JOIN contacts ct ON ct.id = l.contact_id
    JOIN calls c ON c.id = a.after->>'proofRef'
    WHERE a.action = 'lead.stage_changed' AND a.entity_type = 'lead'
      AND a.after->>'status' = ${stageSql("reached")} AND a.after->>'proof' = 'call'
      AND l.status NOT IN (${stageSql("start")}, ${stageSql("attempted")}, ${stageSql("reached")})
      ${opts.leadIds ? sql`AND a.entity_id IN ${opts.leadIds.length ? sql`(${sql.join(opts.leadIds.map((id) => sql`${id}`), sql`, `)})` : sql`(NULL)`}` : sql``}
    ORDER BY a.entity_id, a.created_at DESC, a.id DESC`);
  const past = [...later]
    .filter((r) => !isConnectedCall({ outcome: r.outcome, talkTimeSec: Number(r.talk_time_sec), outcomeByHand: r.outcome_by_hand }, connectedCallSeconds, roles))
    .map((r) => ({
      leadId: r.lead_id,
      name: `${r.first_name ?? ""} ${r.last_name ?? ""}`.trim() || r.email || r.lead_id,
      status: r.status,
      callId: r.call_id,
      talkTimeSec: Number(r.talk_time_sec),
      why: `now ${r.status}; the call was ${r.outcome ?? "no outcome"}, ${r.talk_time_sec} s`,
    }));

  if (!opts.apply) return { moved: toMove.map(as), byHand, look, past };
  const { moved } = await applyContactedCheck(tx, toMove, new Set(toMove.map((r) => r.leadId)), now, (r, label) => ({
    title:
      `Moved back to ${label}: the call that moved it to Contacted (${r.movedByCall!.talkTimeSec ?? 0} s) was not a conversation. ` +
      `A call counts at ${connectedCallSeconds} seconds of talk or more, or when a person's outcome says so (call rule of 23/10/2026).`,
    source: "call-rule",
    cause: "Call rule corrected",
  }));
  return { moved: toMove.filter((r) => moved.includes(r.leadId)).map(as), byHand, look, past };
}
