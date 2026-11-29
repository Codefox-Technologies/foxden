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
 * Outreach moves a lead on its own (Bastian's PRD of 5 October, section 3, Part
 * A): a call, an email or a logged LinkedIn message moves it to Outreach
 * attempted, and a real two-way exchange moves it to Contacted. Forward only,
 * never out of Discovery booked or later, Nurture, Converted or Disqualified
 * (`autoAdvanceLead`). Every writer below runs inside the transaction that
 * recorded the evidence, and each move writes the usual audit entry naming its
 * cause and the milestone row its evidence proves.
 *
 * Only the lead's own person counts: a call is matched to its contact by phone
 * and a synced email by address, exactly as the call log and the Gmail sync
 * already match them. The SDR agent's notes are not outreach and move nothing.
 */

/** One piece of evidence, and the rung it proves. */
interface OutreachMove {
  leadId: string;
  to: OutreachRung;
  actorUserId: string | null;
  /** What caused the move, in words, for the audit entry: "CloudTalk call", "Gmail sync". */
  cause: string;
  /** The same, as a key `after->>'source'` can list back. */
  source: string;
  proof: "call" | "email" | "manual";
  /** The call or activity id that proves it. */
  proofRef: string;
  /** When it really happened: the call's start, the message's time. */
  at: Date;
}

async function moveForOutreach(tx: DbOrTx, m: OutreachMove, now: Date): Promise<AutoAdvanceOutcome> {
  // The team's switch (PROC-12, the outreach_move rule): off, outreach moves no lead and records no move.
  if (!(await notificationRule(tx, "outreach_move")).enabled) return "off";
  // One piece of evidence moves a lead to a rung once, the rule `record`
  // applies to its row: the settling job, a late transcript or a redelivery
  // re-reads the same call, and a lead a person has since moved back (the row
  // voided or not) stays where they put it.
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
  // The rung the lead lands on: its own, or a neighbour while it is archived
  // (Corwin). The milestone row stays the evidence's own rung.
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
        // `proof` and `proofRef` on the audit row are what a later "the earlier
        // move was a mistake" voids the milestone row by (`voidOutreachMove`).
        payload: { cause: m.cause, proof: m.proof, proofRef: m.proofRef },
      },
      evidence: { at: m.at, proof: { kind: m.proof, ref: m.proofRef }, ...(to === m.to ? {} : { rung: m.to }) },
    },
    now,
  );
}

/**
 * The lead a person's evidence moves: the one named, else their newest lead
 * still being worked, as long as it already existed when the evidence happened.
 * A mailbox's first sync reads 90 days back, and a message from March says
 * nothing about a lead the same person re-entered as in October.
 */
async function leadOf(tx: DbOrTx, contactId: string, at: Date, leadId?: string | null): Promise<string | null> {
  if (leadId) return leadId;
  const lead = await openWorkingLead(tx, contactId);
  return lead && lead.createdAt.getTime() <= at.getTime() ? lead.id : null;
}

/**
 * Every address the team sends from, to the user it belongs to: each user's
 * own address and each connected mailbox. A message sent from any of them is
 * outbound wherever the Gmail sync reads it (`mailDirection`).
 */
export async function teamSenders(tx: DbOrTx): Promise<Map<string, string>> {
  const [people, mailboxes, outlook] = await Promise.all([
    tx.select({ email: users.email, userId: users.id }).from(users),
    tx.select({ email: googleConnections.accountEmail, userId: googleConnections.userId }).from(googleConnections),
    // A Microsoft 365 mailbox sends for the team as a Google one does.
    tx.select({ email: microsoftConnections.accountEmail, userId: microsoftConnections.userId }).from(microsoftConnections),
  ]);
  const team = new Map<string, string>();
  for (const r of [...people, ...mailboxes, ...outlook]) if (r.email) team.set(r.email.trim().toLowerCase(), r.userId);
  return team;
}

/** Past the hour, so the settling job finds the call's connected status final. */
const SETTLE_GRACE_MS = 60_000;

/**
 * A call moves the lead of the person it was with. An outbound call with any
 * outcome but wrong_number is an outreach attempt; a connected call
 * (`isConnectedCall`) moves the lead to Contacted, but only once that is final
 * (`isConnectionFinal`): the transcript can still turn a guessed connection
 * into a voicemail. Until then a connected call schedules `call.settle_outreach`
 * for an hour after it ended, which calls this again; the transcript arriving
 * first calls it sooner. A call logged by hand, or an outcome a person
 * corrected (`byHand`), is final at once: no transcript overrides a rep's own
 * word.
 *
 * Called when a call is logged (CloudTalk or by hand), when its transcript
 * lands, when its outcome is corrected, and by the settling job. Safe to call
 * again for the same call: it moves a lead to each rung once (`moveForOutreach`).
 * A call logged by hand is credited to whoever logged it (`loggedBy` on its
 * payload), the way a logged email or LinkedIn message is.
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
  // Review F6 I-3: Cape's calls move leads once Cape is the instance's dialler. Beside CloudTalk (the link on for
  // logging, "Call with Cape" off) they are on the timeline and move nothing.
  if (call.provider === "cape" && !features.capeDial()) return null;
  const manual = call.provider === "manual";
  const named = manual && typeof call.payload?.leadId === "string" ? call.payload.leadId : null;
  // Against when Fennec recorded the call, not its start: a lead entered while
  // the person is still on the phone is the lead that call is about. A call
  // recorded before the lead existed (a redelivery, a late transcript) still
  // moves nothing.
  const leadId = await leadOf(tx, call.contactId, call.recordedAt, named);
  if (!leadId) return "no_lead";

  // An outcome a person set is their word (`outcomeByHand`), never ingest's talk-time guess.
  const [{ connectedCallSeconds }, roles] = await Promise.all([getSettings(tx), callOutcomeRoles(tx)]);
  const connected = isConnectedCall(call, connectedCallSeconds, roles);
  const final = manual || opts.byHand === true || isConnectionFinal(call, now);
  // Their word works both ways (Bastian): an outcome that is not a
  // conversation takes back the Contacted move this call's pickup made, when
  // nothing else on the person's record is one (`planContactedCheck`).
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
      // A Cape call (stage 9) rides the CloudTalk ingest under its own provider, and says so.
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
 * Move a lead back from Contacted to Outreach attempted when its latest move
 * into Contacted was this call's and the Contacted check, run on the lead
 * alone, finds no conversation left: no other connected call, no reply, no
 * meeting, never past Contacted. A lead a person moved, or one that is no
 * longer at Contacted, stays. Audited as the call's outcome.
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

/**
 * An email to the person is an outreach attempt: one Fennec sent (`email_sent`,
 * from a template or a sequence), one a rep logged on the lead page, or one the
 * Gmail sync picked up that anyone on the team sent.
 */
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
 * A message the Gmail sync just recorded for the first time, or a rep imported
 * by hand (`cause` and `source` then name the import). Sent by anyone on the
 * team (`teamSenders`), from whichever mailbox it was read: an outreach
 * attempt, credited to the one who sent it. Sent from the person's own address
 * and not an automatic reply (an out-of-office, a bounce): they wrote back, so
 * Contacted. A message from one of their own colleagues who copied them moves
 * nothing.
 */
export async function moveLeadForSyncedEmail(
  tx: DbOrTx,
  input: {
    contactId: string;
    activityId: string;
    at: Date;
    /** For an outbound message, the user who sent it. */
    senderUserId: string | null;
    direction: "inbound" | "outbound" | null;
    /** The sender is this contact. */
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

/**
 * Log a LinkedIn message or connection request (`sent`) or the person's reply
 * (`reply`) on a lead: the lead page's Log outreach and Log reply buttons and
 * the `log_outreach` tool. Stored as a note with `channel: "linkedin"` and the
 * direction, the shape the funnel reads; a message sent moves the lead to
 * Outreach attempted, a reply to Contacted.
 */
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
