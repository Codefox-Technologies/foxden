import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { calls, googleConnections, leads, microsoftConnections, pipelineMilestones, users } from "@/db/schema";
import { recordActivity } from "@/modules/activities/service";
import { features } from "@/config/env";
import { enqueueJob } from "@/modules/jobs/service";
import { getSettings } from "@/modules/settings/registry";
import { activeRung, autoAdvanceLead, type AutoAdvanceOutcome, type OutreachRung } from "./auto-advance";
import { CONNECTION_FINAL_AFTER_MS, isAttemptOutcome, isConnectedCall, isConnectionFinal } from "./call-outcomes";
import { renameLead } from "./noun";
import { LeadError, openWorkingLead } from "./service";
import { stageLabel } from "./stage-labels";
import { STAGE_KEY, ladderOf } from "./stage-roles";
import { callOutcomeRoles, leadStages } from "@/modules/settings/option-lists";
import { notificationRule } from "@/modules/notifications/rules";
import { applyContactedCheck, planContactedCheck } from "./outreach-backfill";

/**
 * A call, an email or a logged LinkedIn message moves a lead to Outreach attempted; a real exchange moves
 * it to Contacted. Forward only (`autoAdvanceLead`). Every writer runs inside the transaction that
 * recorded the evidence. Only the lead's own person counts. The agent's notes are not outreach and move
 * nothing.
 */

interface OutreachMove {
  leadId: string;
  to: OutreachRung;
  actorUserId: string | null;
  /** In words, for the audit entry: "CloudTalk call", "Gmail sync". */
  cause: string;
  /** The same, as a key `after->>'source'` can list back. */
  source: string;
  proof: "call" | "email" | "manual";
  proofRef: string;
  /** The call's start, or the message's time. */
  at: Date;
}

async function moveForOutreach(tx: DbOrTx, m: OutreachMove, now: Date): Promise<AutoAdvanceOutcome> {
  // The team's switch (the outreach_move rule): off, no lead moves and no move is recorded.
  if (!(await notificationRule(tx, "outreach_move")).enabled) return "off";
  // One piece of evidence moves a lead to a rung once: a late transcript or a redelivery re-reads the same
  // call, and a lead a person has since moved back stays where they put it.
  const [done] = await tx
    .select({ id: pipelineMilestones.id })
    .from(pipelineMilestones)
    .where(
      and(
        eq(pipelineMilestones.leadId, m.leadId),
        eq(pipelineMilestones.step, m.to),
        eq(pipelineMilestones.proof, m.proof),
        eq(pipelineMilestones.proofRef, m.proofRef),
      ),
    )
    .limit(1);
  if (done) return "already_there";
  // Its own rung, or a neighbour while it is archived. The milestone row stays the evidence's own rung.
  const to = activeRung(m.to, ladderOf(await leadStages(tx)));
  if (!to) return "archived";
  const { leadStageLabels } = await getSettings(tx);
  return autoAdvanceLead(
    tx,
    {
      leadId: m.leadId,
      to,
      actorUserId: m.actorUserId,
      because: {
        title: `Moved to ${stageLabel(leadStageLabels, to)}: ${m.cause}.`,
        source: m.source,
        // A later "the earlier move was a mistake" voids the milestone row by these two (`voidOutreachMove`).
        payload: { cause: m.cause, proof: m.proof, proofRef: m.proofRef },
      },
      evidence: { at: m.at, proof: { kind: m.proof, ref: m.proofRef }, ...(to === m.to ? {} : { rung: m.to }) },
    },
    now,
  );
}

/**
 * The one named, else their newest lead still being worked, if it already existed when the evidence
 * happened: a mailbox's first sync reads 90 days back.
 */
async function leadOf(tx: DbOrTx, contactId: string, at: Date, leadId?: string | null): Promise<string | null> {
  if (leadId) return leadId;
  const lead = await openWorkingLead(tx, contactId);
  return lead && lead.createdAt.getTime() <= at.getTime() ? lead.id : null;
}

/**
 * Each user's own address and each connected mailbox: a message from any of them is outbound
 * (`mailDirection`).
 */
export async function teamSenders(tx: DbOrTx): Promise<Map<string, string>> {
  const [people, mailboxes, outlook] = await Promise.all([
    tx.select({ email: users.email, userId: users.id }).from(users),
    tx.select({ email: googleConnections.accountEmail, userId: googleConnections.userId }).from(googleConnections),
    tx.select({ email: microsoftConnections.accountEmail, userId: microsoftConnections.userId }).from(microsoftConnections),
  ]);
  const team = new Map<string, string>();
  for (const r of [...people, ...mailboxes, ...outlook]) if (r.email) team.set(r.email.trim().toLowerCase(), r.userId);
  return team;
}

/** Past the hour, so the settling job finds the connected status final. */
const SETTLE_GRACE_MS = 60_000;

/**
 * An outbound call is an attempt unless it was a wrong number. A connected call moves the lead to
 * Contacted only once that is final (`isConnectionFinal`); until then it schedules `call.settle_outreach`,
 * which calls this again. A call logged by hand, or an outcome a person corrected (`byHand`), is final at
 * once. Safe to call again for the same call. A call logged by hand is credited to `loggedBy`.
 */
export async function moveLeadForCall(
  tx: DbOrTx,
  callId: string,
  opts: { now?: Date; byHand?: boolean } = {},
): Promise<AutoAdvanceOutcome | "no_lead" | null> {
  const now = opts.now ?? new Date();
  const [call] = await tx
    .select({
      id: calls.id,
      provider: calls.provider,
      direction: calls.direction,
      outcome: calls.outcome,
      talkTimeSec: calls.talkTimeSec,
      transcript: calls.transcript,
      startedAt: calls.startedAt,
      endedAt: calls.endedAt,
      recordedAt: calls.createdAt,
      contactId: calls.contactId,
      ownerId: calls.ownerId,
      payload: calls.payload,
      outcomeByHand: calls.outcomeByHand,
    })
    .from(calls)
    .where(eq(calls.id, callId))
    .limit(1);
  if (!call?.contactId) return null;
  // Cape's calls move leads only once Cape is the instance's dialler. Beside CloudTalk they are on the
  // timeline and move nothing.
  if (call.provider === "cape" && !features.capeDial()) return null;
  const manual = call.provider === "manual";
  const named = manual && typeof call.payload?.leadId === "string" ? call.payload.leadId : null;
  // Against when Fennec recorded the call, not its start: a lead entered while the person is still on the
  // phone is the lead that call is about.
  const leadId = await leadOf(tx, call.contactId, call.recordedAt, named);
  if (!leadId) return "no_lead";

  // An outcome a person set is their word, never ingest's talk-time guess.
  const [{ connectedCallSeconds }, roles] = await Promise.all([getSettings(tx), callOutcomeRoles(tx)]);
  const connected = isConnectedCall(call, connectedCallSeconds, roles);
  const final = manual || opts.byHand === true || isConnectionFinal(call, now);
  // A person's outcome that is not a conversation takes back the Contacted move this call's pickup made,
  // when nothing else on the record is one (`planContactedCheck`).
  if (opts.byHand && !connected) await takeBackCallContacted(tx, leadId, call.id, now);
  if (connected && !final) {
    const ended = (call.endedAt ?? call.startedAt).getTime();
    await enqueueJob(
      tx,
      "call.settle_outreach",
      { callId: call.id },
      {
        runAt: new Date(ended + CONNECTION_FINAL_AFTER_MS + SETTLE_GRACE_MS),
        idempotencyKey: `call-outreach:${call.id}`,
      },
    );
  }
  const to: OutreachRung | null =
    connected && final
      ? STAGE_KEY.reached
      : call.direction === "outbound" && isAttemptOutcome(call.outcome, roles)
        ? STAGE_KEY.attempted
        : null;
  if (!to) return null;
  const loggedBy = manual && typeof call.payload?.loggedBy === "string" ? call.payload.loggedBy : null;
  const [logger] = loggedBy
    ? await tx.select({ name: users.name }).from(users).where(eq(users.id, loggedBy)).limit(1)
    : [];
  return moveForOutreach(
    tx,
    {
      leadId,
      to,
      actorUserId: loggedBy ?? call.ownerId,
      // A Cape call comes through the CloudTalk ingest under its own provider.
      cause: manual
        ? loggedBy ? `Call, logged by ${logger?.name || "a user"}` : "Call logged in Fennec"
        : call.provider === "cape" ? "Cape call" : "CloudTalk call",
      source: manual ? "manual-call" : call.provider === "cape" ? "cape-call" : "cloudtalk-call",
      proof: "call",
      proofRef: call.id,
      at: call.startedAt,
    },
    now,
  );
}

/**
 * Only when its latest move into Contacted was this call's and the check finds no conversation left. A
 * lead a person moved, or one no longer at Contacted, stays. Audited as the call's outcome.
 */
async function takeBackCallContacted(tx: DbOrTx, leadId: string, callId: string, now: Date) {
  if (!(await notificationRule(tx, "outreach_move")).enabled) return;
  const [row] = await planContactedCheck(tx, { leadIds: [leadId] });
  if (row?.verdict !== "move" || row.movedByCall?.callId !== callId) return;
  await applyContactedCheck(tx, [row], new Set([leadId]), now, (_, label) => ({
    title: `Moved back to ${label}: the call's outcome was changed and it was not a conversation.`,
    source: "call-outcome",
    cause: "Call outcome changed",
  }));
}

/** One Fennec sent, one a rep logged, or one the sync picked up that anyone on the team sent. */
export async function moveLeadForEmail(
  tx: DbOrTx,
  input: {
    contactId: string;
    leadId?: string | null;
    activityId: string;
    at: Date;
    actorUserId: string | null;
    cause: string;
    source: string;
  },
  now = new Date(),
): Promise<AutoAdvanceOutcome | "no_lead"> {
  const leadId = await leadOf(tx, input.contactId, input.at, input.leadId);
  if (!leadId) return "no_lead";
  return moveForOutreach(
    tx,
    {
      leadId,
      to: STAGE_KEY.attempted,
      actorUserId: input.actorUserId,
      cause: input.cause,
      source: input.source,
      proof: "email",
      proofRef: input.activityId,
      at: input.at,
    },
    now,
  );
}

/**
 * `cause` and `source` name the import for one a rep imported by hand. Sent by anyone on the team: an
 * outreach attempt, credited to the sender. From the person's own address and not an automatic reply:
 * Contacted. From one of their colleagues: moves nothing.
 */
export async function moveLeadForSyncedEmail(
  tx: DbOrTx,
  input: {
    contactId: string;
    activityId: string;
    at: Date;
    /** Null unless it is outbound. */
    senderUserId: string | null;
    direction: "inbound" | "outbound" | null;
    fromContact: boolean;
    autoReply: boolean;
    cause?: string;
    source?: string;
  },
  now = new Date(),
): Promise<AutoAdvanceOutcome | "no_lead" | null> {
  const cause = input.cause ?? "Gmail sync";
  const source = input.source ?? "gmail-sync";
  if (input.direction === "outbound") {
    return moveLeadForEmail(tx, { ...input, actorUserId: input.senderUserId, cause, source }, now);
  }
  if (!input.fromContact || input.autoReply) return null;
  const leadId = await leadOf(tx, input.contactId, input.at);
  if (!leadId) return "no_lead";
  return moveForOutreach(
    tx,
    {
      leadId,
      to: STAGE_KEY.reached,
      actorUserId: null,
      cause,
      source,
      proof: "email",
      proofRef: input.activityId,
      at: input.at,
    },
    now,
  );
}

export const OUTREACH_DIRECTIONS = ["sent", "reply"] as const;
export type OutreachDirection = (typeof OUTREACH_DIRECTIONS)[number];

/** Stored as a note with `channel: "linkedin"` and the direction, the shape the funnel reads. */
export async function logOutreach(
  tx: DbOrTx,
  input: {
    leadId: string;
    channel: "linkedin";
    direction: OutreachDirection;
    note?: string | null;
    occurredAt?: Date | null;
    actorUserId: string;
  },
  now = new Date(),
): Promise<{ activityId: string; moved: boolean }> {
  const [lead] = await tx
    .select({ id: leads.id, contactId: leads.contactId })
    .from(leads)
    .where(eq(leads.id, input.leadId))
    .limit(1);
  if (!lead) throw new LeadError(renameLead("Lead not found", (await getSettings(tx)).leadNoun));
  const at = input.occurredAt ?? now;
  if (at.getTime() > now.getTime()) throw new LeadError("A message can't be logged with a time in the future.");
  const [actor] = await tx.select({ name: users.name }).from(users).where(eq(users.id, input.actorUserId)).limit(1);
  const reply = input.direction === "reply";
  const activityId = await recordActivity(tx, {
    kind: "note",
    subjectType: "contact",
    subjectId: lead.contactId,
    contactId: lead.contactId,
    actorUserId: input.actorUserId,
    title: reply ? "LinkedIn reply" : "LinkedIn message",
    body: input.note?.trim() || null,
    occurredAt: at,
    payload: { channel: input.channel, direction: input.direction, leadId: lead.id },
  });
  const outcome = await moveForOutreach(
    tx,
    {
      leadId: lead.id,
      to: reply ? STAGE_KEY.reached : STAGE_KEY.attempted,
      actorUserId: input.actorUserId,
      cause: `LinkedIn, logged by ${actor?.name || "a user"}`,
      source: "linkedin",
      proof: "manual",
      proofRef: activityId,
      at,
    },
    now,
  );
  return { activityId, moved: outcome === "advanced" };
}
