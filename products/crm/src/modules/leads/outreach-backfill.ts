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
 * The two one-off checks Part A of Bastian's PRD of 5 October asks for before
 * the outreach moves can be trusted on existing data. Each plans first (a list
 * a person reads) and writes only when the script is run with `--apply`, in one
 * transaction; a second run finds nothing left to do. The scripts are
 * `scripts/backfill-email-direction.ts` and `scripts/check-contacted-leads.ts`.
 */

/** One Gmail- or Outlook-synced note with no direction yet, and the direction it would get. */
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
 * Every Gmail or Outlook note (synced, or imported by hand) written before it stored
 * `direction`, with the direction `mailDirection` reads from its sender, the
 * mailbox it was synced from and the team's addresses (`teamSenders`), the
 * rule the sync now writes by: whatever anyone on the team sent is outbound.
 * Whether a past message was an automatic reply cannot be known: its headers
 * were never kept, so `autoReply` is not filled in.
 */
export async function planDirectionBackfill(tx: DbOrTx): Promise<DirectionFill[]> {
  const rows = await tx
    .select({
      activityId: activities.id,
      title: activities.title,
      occurredAt: activities.occurredAt,
      participants: activities.participants,
      // The mailbox of the provider that wrote the note (an `outlook-*` source is
      // Microsoft 365's), as Settings, Synced email reads it: one person may have both.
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

/** Write the planned directions onto the notes still without one. Returns how many were written. */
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

/** What the check says about one lead at Contacted. */
export type ContactedVerdict =
  /** A connected call or a reply: it really is Contacted, and stays. */
  | "keep"
  /** Outbound attempts only: it moves back to Outreach attempted once approved. */
  | "move"
  /**
   * It stays until a person has read its records: it once reached Discovery
   * booked or later, or a note may record a conversation the check cannot read
   * (a LinkedIn note from before Log reply, with no direction; a WhatsApp note).
   */
  | "look"
  /** Nothing found either way: it stays, and is listed for a person to look at. */
  | "nothing_found";

interface ContactedCheckRow {
  leadId: string;
  name: string;
  verdict: ContactedVerdict;
  /** What decided it, in words, then the lead's evidence with its kind and date, for the list. */
  why: string;
  /** For `move`: the earliest attempt, which proves Outreach attempted in the milestone log. */
  firstAttempt: { proof: "call" | "email" | "manual"; ref: string; at: Date } | null;
  /**
   * The call whose automatic move put the lead at Contacted, when its latest
   * move into Contacted was one; null when a person, a message or nothing on
   * record put it there (`scripts/correct-call-contacted.ts` leaves those).
   */
  movedByCall: { callId: string; talkTimeSec: number | null } | null;
}

/** One call or message on the person's record, as the check reads it. */
interface Evidence {
  label: string;
  at: Date;
  ref: string;
  /** A conversation: a connected call, or a reply they wrote. */
  reply?: boolean;
  /** An outbound attempt, and what proves it in the milestone log. */
  attempt?: "call" | "email" | "manual";
  /** May record a conversation the check cannot read: a person decides. */
  unclear?: boolean;
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Every lead at Contacted, checked against its person's calls and messages.
 * A connected call (`isConnectedCall`), an email from their own address,
 * synced or imported by hand, that was not an automatic reply, or a LinkedIn
 * reply keeps it. A lead that once reached Discovery booked or later (its
 * stage history or a milestone row says so), or whose person has a LinkedIn
 * note with no direction or a WhatsApp note, is listed for a person to look
 * at. Otherwise an outbound attempt (a call with any outcome but wrong_number,
 * an email Fennec sent or a rep logged, a synced or imported email out of a
 * rep's mailbox, a LinkedIn message) lists it to move back to Outreach
 * attempted. With neither it stays. Each row lists the evidence it read, so
 * Bastian can see why. Run the direction backfill first, so the emails recorded
 * before Gmail notes stored a direction count as attempts.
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
  // Moved back from Discovery booked or later: its Contacted move may be all
  // that is left of a real booking, so a person reads it before anything moves.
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
  // Each lead's latest move into Contacted, newest first so the first seen wins.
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

/** What one message or note on the person's record says, for the check. */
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
 * Move the leads Bastian approved back to Outreach attempted. Only an approved
 * lead the check, run again now, still lists to move: one that has had a
 * conversation since, or is no longer at Contacted, is left alone and returned
 * in `skipped`, so the list he said yes to is the most that can change.
 *
 * The move asks nobody "was the earlier move a mistake?": that answer voids
 * every forward move it undoes, and the check is about Contacted alone. The
 * lead's own Contacted rows are voided instead, whatever proved them (a move,
 * a call, a message, an earlier backfill), with the rows they filled in, and
 * the earliest attempt is recorded as what proves Outreach attempted.
 */
export async function applyContactedCheck(
  tx: DbOrTx,
  rows: readonly ContactedCheckRow[],
  approved: ReadonlySet<string>,
  now = new Date(),
  /** What the move back says and is audited as; the Contacted check's own words when left out. */
  because?: (row: ContactedCheckRow, attemptedLabel: string) => { title: string; source: string; cause: string },
): Promise<{ moved: string[]; skipped: string[] }> {
  const { leadStageLabels } = await getSettings(tx);
  const moved: string[] = [];
  // Outreach attempted archived (Corwin): there is nowhere to move them back to.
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

/** One lead the call correction reads, for its list. */
export interface CallContactedRow {
  leadId: string;
  name: string;
  /** The stage it is at now. */
  status: string;
  /** The call that moved it to Contacted, and its talk time. */
  callId: string;
  talkTimeSec: number | null;
  why: string;
}

/**
 * The correction after Bastian's call rule (`connected_call_seconds`,
 * a pickup judged by talk time, a person's outcome both ways): every lead at
 * Contacted whose latest move into Contacted was a call's, and that the
 * Contacted check (`planContactedCheck`, the same rule the live moves read)
 * now finds no conversation for, moves back to Outreach attempted, audited
 * with the source `call-rule` and the rule in words. Left alone and listed:
 * a lead at Contacted a person, a message or nothing on record put there
 * (`byHand`), one the check gives to a person to read (`look`: it was past
 * Contacted once, or a note may hold a conversation), and a lead past
 * Contacted, converted, disqualified or in nurture whose Contacted move rested
 * on such a call (`past`). Writes only with `apply`; a second run finds
 * nothing to move.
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

  // Past Contacted: each lead's latest call move into Contacted, on a call that is no conversation now.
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
