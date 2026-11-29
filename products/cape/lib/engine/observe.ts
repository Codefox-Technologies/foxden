import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { admissions, interactions, legs, mediaSessions } from "@/lib/db/schema/engine";
import { resources } from "@/lib/db/schema/engine";
import { commands, operations } from "@/lib/db/schema/executor";
import { observationInbox, observations, rawPayloads } from "@/lib/db/schema/observations";
import { driverConfig } from "@/lib/driver/config";
import { agentSessions } from "@/lib/db/schema/scope";
import { newId } from "@/lib/ids";
import { acceptOnEvidence, evidenceEntry } from "@/lib/executor/evidence";
import { decide, type Decision } from "./decide";
import { agentJoinedSql, onAgentJoined, onAgentLeft, onHoldObserved } from "./reattach";
import { planRecording } from "./recording";
import { classifyInteraction, markVisitAnswered, onCustomerLeft, onCustomerLegEnded, voicemailRedirectInFlight } from "./voicemail";
import type { EngineLease } from "./lease";
import { tickItem } from "./tick-item";
import { spanOnHeld, spanOnUnheld } from "./hold-spans";
import { onInteractionClosed } from "./lifecycle";
import { onExternalGone, onExternalJoined, onExternalRinging, onTransferJoined } from "./transfer";
import { ownerActive } from "./agent";
import { resetMissesOnConnect } from "./assign";
import { onConsultJoined } from "./consult";
import { onSupervisorJoined, onSupervisorLeft, supervisorAuthorityCurrent } from "./supervise";
import { onOutboundAgentJoined, onOutboundAgentLeft, onOutboundAnswered, onOutboundLegEnded, onOutboundRinging, onOutboundRoomEnded, onOutboundRoomEndedAfterAnswer } from "./outbound";

/** An outbound customer leg's end, as the call-status said it (`lib/driver/intake/call-status.ts` keeps these on its payload). */
function outboundEnd(obs: typeof observations.$inferSelect, endedByUs: boolean) {
  const p = obs.payload;
  return { callStatus: String(p.callStatus ?? "completed"), sipCause: typeof p.sipHangupCause === "string" ? p.sipHangupCause : null,
    answeredTime: typeof p.answeredTime === "string" ? p.answeredTime : null, endedByUs, causedByObservationId: obs.id };
}

const callbackFacts = ["session.started", "session.ended", "member.left", "member.held", "member.unheld",
  "member.muted", "member.unmuted", "member.speech_started", "member.speech_stopped", "member.modified",
  "announcement.ended", "announcement.failed", "dial.ended"];

/** DI A1: a customer admission whose join was confirmed (its operation
 * effected) is the call's anchor, not an agent-routing decision. Transfers and
 * a failed transfer's return move the routing generation without revoking it;
 * only withdrawing it (hang-up) does. A customer join never confirmed before
 * the generation moved is still an obsolete late join. */
export const anchoredCustomerSql = sql`(${admissions.role} = 'customer' AND EXISTS (SELECT 1 FROM operations o
  WHERE o.id = ${admissions.operationId} AND o.state = 'effected'))`;

async function cleanupObsoleteLeg(d: Decision, command: typeof commands.$inferSelect) {
  const { tx } = d;
  const effect = command.desiredEffect;
  const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, command.interactionId!)).for("update");
  const current = await tx.select().from(admissions).where(and(eq(admissions.legId, String(effect.legId)), eq(admissions.state, "admitted"),
    or(eq(admissions.routingGeneration, interaction.routingGeneration), anchoredCustomerSql))).limit(1);
  // A stale event is not proof that the leg itself is obsolete. A current
  // admission protects it from destructive cleanup (ADM-3 / FX-20). So does
  // the anchored customer's (DI A1): see `anchoredCustomerSql`.
  if (current.length && interaction.state === "live") return;
  const pending = await tx.select().from(commands).where(and(eq(commands.interactionId, interaction.id),
    sql`${commands.desiredEffect}->>'kind' = 'leg.terminate-obsolete'`,
    sql`${commands.desiredEffect}->>'legId' = ${String(effect.legId)}`)).limit(1);
  if (pending.length) return;
  // Review EB A1: the obsolete leg alone — its barrier, its pending work, its
  // dispatched work. The room it shares is not enough: a late, obsolete join
  // never quarantines another member's join (the sender's return join to the
  // caller it shares a room with), whose own callback would then never be
  // effected, leaving that member in the room with no admission.
  const obsoleteLeg = String(effect.legId);
  const ownLeg = sql`${commands.desiredEffect}->>'legId' = ${obsoleteLeg}`;
  const rows = await tx.select().from(resources).where(eq(resources.id, obsoleteLeg));
  const expectations = await d.revise(rows.map(r => ({ resourceId: r.id, kind: r.kind, observedRevision: r.currentRevision, barrierSeq: r.barrierSeq })), true);
  const operationId = newId("opr"), commandId = newId("cmd");
  const scope = { tenantId: command.tenantId, clientId: command.clientId, interactionId: command.interactionId };
  await tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` }).where(eq(admissions.id, String(effect.admissionId)));
  // FX-12: pending work below the raised barrier is cancelled; dispatched
  // work is quarantined and continues to carry its execution uncertainty.
  await tx.update(commands).set({ state: "cancelled", failureReason: "superseded", settledAt: sql`clock_timestamp()` })
    .where(and(eq(commands.interactionId, interaction.id), eq(commands.state, "pending"), ownLeg));
  await tx.update(commands).set({ quarantinedAt: sql`clock_timestamp()` })
    .where(and(eq(commands.interactionId, interaction.id), inArray(commands.state, ["submitted", "uncertain", "accepted", "unresolved"]), ownLeg));
  await tx.insert(operations).values({ id: operationId, ...scope, kind: "terminate-obsolete-leg", effectObservation: "leg.ended",
    effectDeadline: sql`clock_timestamp() + interval '60 seconds'` });
  await tx.insert(commands).values({ id: commandId, operationId, ...scope, resourceId: expectations[0].resourceId,
    affectedResources: expectations.map(r => r.resourceId), resourceExpectations: expectations, fenceClass: "epoch-only",
    leaderEpoch: d.leaderEpoch, decisionSeq: d.seq, decisionOrdinal: d.ordinal(), routingGeneration: null, agentSessionGeneration: null,
    campaignEpoch: null, claimId: null, reservationRefs: [], attemptId: null, deadlineTokenId: null, policyRef: null, dependsOn: [],
    deadline: sql`clock_timestamp() + interval '30 seconds'`, desiredEffect: { kind: "leg.terminate-obsolete", legId: effect.legId },
    effectClass: "convergent", conflictClass: "ordinary", priority: "preemptive", capabilityRefs: [] });
  await d.event("late_join.cleanup_requested", { commandId, operationId, legId: effect.legId }, scope);
}

/** ADM-3: an agent member is current only while the agent session it was
 * admitted under is still the agent's active session at that generation. A
 * superseded console's join is stale and takes the obsolete-leg path. */
export async function agentAuthorityCurrent(d: Decision, admission: typeof admissions.$inferSelect): Promise<boolean> {
  // Stage 5e: a lead's supervisor leg is current while her monitor session and the supervision are (`lib/engine/supervise.ts`).
  if (admission.role === "supervisor") return supervisorAuthorityCurrent(d, admission);
  if (admission.role !== "agent") return true;
  const [leg] = await d.tx.select().from(legs).where(eq(legs.id, admission.legId!));
  if (!leg?.agentSessionId || leg.agentSessionGeneration !== admission.agentSessionGeneration) return false;
  const [session] = await d.tx.select().from(agentSessions).where(eq(agentSessions.id, leg.agentSessionId)).for("share");
  return session?.state === "active" && session.generation === admission.agentSessionGeneration && await ownerActive(d, session.userId);
}

/**
 * A join's effect, applied: the operation is `effected` and everything the
 * room now having this member means follows. The `member.joined` callback runs
 * it once that callback is correlated as current and timely; review EA (A1, B2)
 * has the RN-8 / takeover-inventory read run the SAME steps when it finds the
 * member in the room while the operation is still inside its effect deadline
 * (`RECONCILERS` → `JOIN.settle`), so a lost callback no longer leaves an
 * answered caller to be timed out of the conversation, or a queued caller
 * never offered and never recorded. The caller checks currency; this never
 * re-checks it. The command's own state is the caller's to write.
 */
export async function effectJoin(d: Decision, at: { command: typeof commands.$inferSelect; operation: typeof operations.$inferSelect;
  admission: typeof admissions.$inferSelect; interaction: typeof interactions.$inferSelect },
  by: { evidence: "member.joined"; observationId: string; afterDeadline?: boolean } | { evidence: "participant.read"; observationId?: undefined; afterDeadline?: boolean }): Promise<void> {
  const { tx } = d;
  const { command, operation, admission, interaction } = at;
  const obsId = by.observationId ?? null;
  await tx.update(operations).set({ state: "effected", failureReason: null, settledAt: sql`clock_timestamp()` }).where(eq(operations.id, operation.id));
  // The founder's ruling (`./join-evidence.ts`): a read past the deadline is proof, and the log says it was that.
  // Full review I-3: and a caller's buffered callback past it.
  const late = !by.afterDeadline ? {} : by.evidence === "participant.read" ? { afterDeadline: true, ruling: "2026-10-07 join read after deadline" }
    : { afterDeadline: true, ruling: "2026-10-16 caller's buffered join after deadline" };
  await d.event("operation.effected", { operationId: operation.id, commandId: command.id, evidence: by.evidence, ...late },
    { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id, routingGeneration: command.routingGeneration,
      ...(obsId ? { causedByObservationId: obsId } : {}) });
  const scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
  if (admission.role === "agent") {
    // SP-4: an agent back in the room lifts a standing customer hold (never one she asked for on this admission).
    await onAgentJoined(d, admission.mediaSessionId, scope, obsId, admission.id);
    // `02` §3.2: the caller is answered; their queue visit exits `answered`.
    await markVisitAnswered(d, interaction.id, obsId);
    // TX-3 / TX-6: the transfer's target (or the returning originator) is in the room.
    const [who] = await tx.select({ userId: agentSessions.userId, agentSessionId: agentSessions.id }).from(legs).innerJoin(agentSessions, eq(agentSessions.id, legs.agentSessionId))
      .where(eq(legs.id, admission.legId!));
    await onTransferJoined(d, interaction.id, who?.userId ?? null, obsId);
    // Stage 5c: the consulted colleague is in the room (the consult connects), or its originator is back.
    await onConsultJoined(d, interaction.id, who ?? null, admission.legId!, obsId);
    // MS-5 (0037): a confirmed join to a caller resets the agent's miss counter (not her own outbound room's join).
    const [room] = await tx.select({ kind: mediaSessions.kind }).from(mediaSessions).where(eq(mediaSessions.id, admission.mediaSessionId));
    if (room?.kind === "main-customer") {
      const [leg] = await tx.select({ agentSessionId: legs.agentSessionId }).from(legs).where(eq(legs.id, admission.legId!));
      await resetMissesOnConnect(d, leg?.agentSessionId ?? null, scope);
    }
    // Plan 03 P1: the agent confirmed in her outbound room — only now is the customer dialled.
    await onOutboundAgentJoined(d, admission, obsId);
  }
  // TX-8: the external party answered — the transfer completes and the caller is unheld.
  if (admission.role === "external") await onExternalJoined(d, admission.legId!, admission.mediaSessionId, obsId);
  // Stage 5e: the lead is in the room, listening; a mode she asked for before the join is applied now.
  if (admission.role === "supervisor") await onSupervisorJoined(d, admission, obsId);
  // E4: the plan exists before any audio — written as the customer is confirmed in the room. Plan 03 §3.5: not an
  // outbound customer's join before the answer (a join is not an answer); the answer starts that recording.
  if (admission.role === "customer") {
    const [room] = await tx.select({ kind: mediaSessions.kind }).from(mediaSessions).where(eq(mediaSessions.id, admission.mediaSessionId));
    if (room?.kind !== "outbound-prejoin") await planRecording(d, scope, admission.legId!, obsId);
  }
}

/** Consume NORMALIZED observations linked to pending verified inbox rows.
 * Raw instruction receipts are never candidates, so recovery cannot mint a call. */
export async function applyObservation(owner: EngineLease, observationId: string): Promise<void> {
  await decide(owner, async d => {
    const { tx } = d;
    const [obs] = await tx.select().from(observations).where(eq(observations.id, observationId)).for("update");
    if (!obs || obs.appliedAt || !obs.inboxId) return;
    const [receipt] = await tx.select().from(observationInbox).where(eq(observationInbox.id, obs.inboxId)).for("update");
    if (!receipt || receipt.state !== "pending" || receipt.signatureVerified !== "yes") return;
    const [command] = obs.causingCommandId ? await tx.select().from(commands).where(eq(commands.id, obs.causingCommandId)).for("update") : [];
    const [operation] = command ? await tx.select().from(operations).where(eq(operations.id, command.operationId)).for("update") : [];
    let reason = "unmatched_effect";
    const scoped = command && operation && obs.ownershipState === "attributed" && obs.completeness === "observed" &&
      obs.tenantId === command.tenantId && obs.clientId === command.clientId && obs.interactionId === command.interactionId &&
      obs.causingOperationId === command.operationId && operation.effectObservation === obs.type && obs.legId === command.desiredEffect.legId;
    // 0018: an external participant we originated joins exactly as a member we admitted by document does.
    if (scoped && obs.type === "member.joined" && (command.desiredEffect.kind === "member.join" || command.desiredEffect.kind === "participant.originate")) {
      const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, command.interactionId!)).for("update");
      const [admission] = await tx.select().from(admissions).where(eq(admissions.id, String(command.desiredEffect.admissionId))).for("update");
      // Stage 5e: a lead's supervisor join follows the customer (`03` §2.6) — a transfer moving the call's routing
      // generation after it was decided does not make it stale; her own authority is (`agentAuthorityCurrent`).
      const supervisor = admission?.role === "supervisor";
      const current = interaction?.state === "live" && obs.generationsEchoed?.routingGeneration === command.routingGeneration &&
        (supervisor || interaction.routingGeneration === command.routingGeneration) && admission?.routingGeneration === command.routingGeneration &&
        admission.state === "admitted" && admission.operationId === command.operationId && obs.admissionId === admission.id &&
        obs.mediaSessionId === admission.mediaSessionId && obs.payload.planRevision === command.desiredEffect.planRevision &&
        await agentAuthorityCurrent(d, admission);
      // DI A1: the live anchored customer, correlated exactly as `current` is
      // but at the generation it was admitted under. A transfer or a failed
      // transfer's return moves the interaction's routing generation; neither
      // revokes the caller, so a repeated join of theirs is still that join.
      const anchored = interaction?.state === "live" && admission?.role === "customer" && admission.state === "admitted" &&
        obs.generationsEchoed?.routingGeneration === command.routingGeneration && admission.routingGeneration === command.routingGeneration &&
        admission.operationId === command.operationId && obs.admissionId === admission.id && obs.mediaSessionId === admission.mediaSessionId &&
        obs.payload.planRevision === command.desiredEffect.planRevision;
      const timely = await tx.execute(sql`SELECT 1 FROM operations WHERE id = ${operation.id}
        AND state IN ('planned', 'in_flight') AND effect_deadline > clock_timestamp()`);
      if ((current || anchored) && operation.state === "effected" && !command.quarantinedAt) {
        // OBS-24: deliveries without occurrence keys may repeat a known effect.
        // Idempotent application must not turn the second join into an eviction.
        reason = "effected";
      } else if (current && timely.length && !command.quarantinedAt && ["submitted", "uncertain", "accepted"].includes(command.state)) {
        await tx.update(commands).set({ state: "accepted", settledAt: sql`clock_timestamp()` }).where(eq(commands.id, command.id));
        await effectJoin(d, { command, operation, admission, interaction }, { evidence: "member.joined", observationId: obs.id });
        reason = "effected";
      } else if (current && !timely.length && admission.role === "customer" && !command.quarantinedAt && ["submitted", "uncertain", "accepted"].includes(command.state) &&
          (operation.state === "planned" || operation.state === "in_flight" || (operation.state === "failed" && operation.failureReason === "effect_deadline_exceeded")) &&
          !(await voicemailRedirectInFlight(tx, interaction.id))) {
        // Full review I-3: the caller's own join, failed only on the clock — the worker was down past its deadline and
        // this callback was buffered meanwhile. It is the ruling's proof (`./join-evidence.ts`) by callback: the
        // caller is in the room and is the call's anchor, so the join is effected. Ending it as an obsolete leg hung up
        // on a caller who had been queued the whole time. (Not once a max-wait redirect is taking them out of the room.)
        await acceptOnEvidence(tx, command.id, evidenceEntry("provider-callback", "conference-status", "participant-join", "effect-observed"));
        await effectJoin(d, { command, operation, admission, interaction }, { evidence: "member.joined", observationId: obs.id, afterDeadline: true });
        reason = "effected";
      } else {
        reason = "obsolete_or_late_join";
        // Once the deadline has failed, revoke its old admission before testing
        // whether this exact leg still has another current authority.
        if (current && !timely.length) await tx.update(admissions).set({ state: "refused" }).where(eq(admissions.id, admission.id));
        // A superseded agent's admission is otherwise untouched by the checks
        // above and would shield its own leg from cleanup (SP-3, ADM-3).
        if (admission?.state === "admitted" && !(await agentAuthorityCurrent(d, admission)))
          await tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` }).where(eq(admissions.id, admission.id));
        await cleanupObsoleteLeg(d, command);
      }
    } else if (scoped && obs.type === "leg.ended" && command.desiredEffect.kind === "leg.terminate-obsolete") {
      const timely = await tx.execute(sql`SELECT 1 FROM operations WHERE id = ${operation.id}
        AND state IN ('planned', 'in_flight') AND effect_deadline > clock_timestamp()`);
      if (timely.length) await tx.update(operations).set({ state: "effected", settledAt: sql`clock_timestamp()` })
        .where(eq(operations.id, operation.id));
      await tx.update(legs).set({ state: "ended", endedAt: obs.providerTime, endInitiator: "unknown" }).where(eq(legs.id, obs.legId!));
      // RN-4 / ES-7: the leg's end IS this convergent command's end state, so
      // the command resolves `accepted` even when the operation missed its
      // deadline, and an open unresolved record is closed by the evidence.
      const commandAccepted = await acceptOnEvidence(tx, command.id,
        evidenceEntry("provider-callback", "call-status", String(obs.payload.callStatus ?? "ended"), "effect-observed"));
      // A late termination is still a resource fact, but OP-2/OP-4 do not let
      // it turn a missed deadline (or an already failed operation) into success.
      await d.event(timely.length ? "cleanup.effected" : "cleanup.termination_observed", { operationId: operation.id, legId: obs.legId, commandId: command.id, commandAccepted },
        { tenantId: obs.tenantId, clientId: obs.clientId, interactionId: obs.interactionId, causedByObservationId: obs.id });
      reason = "effected";
      // 0018: our termination of an external leg (a failed transfer, its cap, the call ending) — the transfer decides what follows.
      const [ended] = await tx.select({ role: legs.role, attemptId: legs.attemptId }).from(legs).where(eq(legs.id, obs.legId!));
      if (ended?.role === "external") await onExternalGone(d, obs.legId!, obs.id, String(obs.payload.callStatus ?? "completed"));
      // Plan 03 P1: our own termination of an outbound customer leg (the agent hung up, the ring ran out, the call ended).
      if (ended?.role === "customer" && ended.attemptId) await onOutboundLegEnded(d, obs.legId!, outboundEnd(obs, true));
    } else if (obs.type === "leg.ended" && !obs.causingCommandId && obs.ownershipState === "attributed" && obs.completeness === "observed") {
      // No termination of ours to correlate: still a resource fact. The leg is
      // ended at the provider's time (never an invented one) and, per OBS-21,
      // by an initiator nobody has evidence for. Nothing else is released.
      const [leg] = await tx.select().from(legs).where(eq(legs.id, obs.legId!)).for("update");
      if (leg && leg.interactionId === obs.interactionId && leg.tenantId === obs.tenantId) {
        if (leg.state !== "ended") await tx.update(legs).set({ state: "ended", endedAt: obs.providerTime, endInitiator: "unknown" }).where(eq(legs.id, leg.id));
        await d.event("leg.ended", { ...obs.payload, legId: leg.id }, { tenantId: obs.tenantId, clientId: obs.clientId,
          interactionId: obs.interactionId, causedByObservationId: obs.id, occurredAt: obs.providerTime, timingQuality: obs.timingQuality });
        reason = "effected";
        // `02` §3.1: the customer's last leg ending ends the contact (and is
        // what closes a voicemail answer, which has no room).
        if (leg.role === "customer") await onCustomerLegEnded(d, leg.id, obs,
          { tenantId: obs.tenantId!, clientId: obs.clientId!, interactionId: obs.interactionId! });
        // Plan 03 P1: an outbound customer's final status is the attempt's result.
        if (leg.role === "customer" && leg.attemptId) await onOutboundLegEnded(d, leg.id, outboundEnd(obs, false));
        // 0018: an external leg ending — before it answered (busy, no-answer, failed) or after (TX-2).
        if (leg.role === "external") await onExternalGone(d, leg.id, obs.id, String(obs.payload.callStatus ?? "completed"));
        // Stage 5e: the lead's call ended (before it joined, or its leave was missed).
        if (leg.role === "supervisor") await onSupervisorLeft(d, leg.id, obs.id);
        // Found live: an agent's browser call can die before it ever joins
        // (Twilio `no-answer` 0.6 s after the join document). Such a leg never
        // LEAVES the room, so nothing else withdraws its admission, and the
        // caller would never be offered again. A leg that did join and whose
        // leave was missed is a lost agent, handled as one (SP-4).
        if (leg.role === "agent") {
          const [admission] = await tx.select().from(admissions).where(and(eq(admissions.legId, leg.id), eq(admissions.state, "admitted"))).for("update");
          if (admission) {
            const scope = { tenantId: obs.tenantId!, clientId: obs.clientId!, interactionId: obs.interactionId! };
            // Full review m3: a join confirmed by a read wrote no `member.joined`; its operation is effected.
            const [{ joined }] = await tx.execute<{ joined: boolean }>(sql`SELECT ${agentJoinedSql(leg.id, admission.operationId)} AS joined`);
            if (joined) { await onAgentLeft(d, { ...obs, admissionId: admission.id }, scope); await onOutboundAgentLeft(d, scope, obs.id); }
            else {
              await tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` }).where(eq(admissions.id, admission.id));
              await d.event("agent.lost_before_join", { legId: leg.id, admissionId: admission.id }, { ...scope, causedByObservationId: obs.id });
            }
          }
        }
      }
    } else if (obs.type === "leg.ringing" && obs.ownershipState === "attributed" && obs.completeness === "observed") {
      // 0018: an external leg's endpoint is alerting — TX-4's alerting point. Plan 03 P1: and an outbound customer's.
      const [leg] = await tx.select().from(legs).where(eq(legs.id, obs.legId!));
      if (leg?.role === "external" && leg.interactionId === obs.interactionId && leg.tenantId === obs.tenantId) {
        await onExternalRinging(d, leg.id, obs.id);
        reason = "effected";
      } else if (leg?.role === "customer" && leg.attemptId && leg.interactionId === obs.interactionId && leg.tenantId === obs.tenantId) {
        if (await onOutboundRinging(d, leg.id, obs.id)) reason = "effected";
      }
    } else if (obs.type === "leg.answered" && obs.ownershipState === "attributed" && obs.completeness === "observed") {
      // Plan 03 §3.5: an outbound customer's call-status `answered` — the answer, which a conference join is not.
      const [leg] = await tx.select().from(legs).where(eq(legs.id, obs.legId!));
      if (leg?.role === "customer" && leg.attemptId && leg.interactionId === obs.interactionId && leg.tenantId === obs.tenantId) {
        if (await onOutboundAnswered(d, leg.id, "call-status", obs.id)) reason = "effected";
      }
    } else if (callbackFacts.includes(obs.type) && obs.ownershipState === "attributed" && obs.completeness === "observed") {
      const [interaction] = obs.interactionId ? await tx.select().from(interactions).where(eq(interactions.id, obs.interactionId)) : [];
      const [session] = obs.mediaSessionId ? await tx.select().from(mediaSessions).where(eq(mediaSessions.id, obs.mediaSessionId)) : [];
      const [leg] = obs.legId ? await tx.select().from(legs).where(eq(legs.id, obs.legId)) : [];
      if (interaction && session?.interactionId === interaction.id && obs.tenantId === interaction.tenantId && obs.clientId === interaction.clientId &&
          (!obs.legId || (leg?.interactionId === interaction.id && leg.tenantId === interaction.tenantId))) {
        // These are observed membership/dial facts, not proof that our command
        // caused them, nor authority to spend a token, end a leg or grant media.
        reason = "effected";
        // The one fact projected here: the provider says the room is gone, so
        // the room is recorded ended, and the call with it when that room was
        // the customer's (CL-1 makes the customer's exit end it). Legs are left
        // alone — leaving a room is not termination (AD-7), and nothing here
        // releases capacity. Without this every past call stays `live` and is
        // offered to agents forever.
        const scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
        if (obs.type === "member.left" && leg?.role === "agent") {
          await onAgentLeft(d, obs, scope);
          // Review 3a I3: an outbound call still ringing loses its customer leg at once when its agent leaves — never
          // left to the next sweep, where an answer landing first would find nobody in the room.
          await onOutboundAgentLeft(d, scope, obs.id);
        }
        if (obs.type === "member.left" && leg?.role === "customer") await onCustomerLeft(d, obs, scope);
        if (obs.type === "member.left" && leg?.role === "external") await onExternalGone(d, leg.id, obs.id, null);
        // Stage 5e: the lead's leg left the room (she hung up, or her line dropped): her monitoring is over.
        if (obs.type === "member.left" && leg?.role === "supervisor") await onSupervisorLeft(d, leg.id, obs.id);
        if (obs.type === "member.left" && leg && leg.role !== "customer" && leg.role !== "external") await onTerminatedLegLeft(d, leg.id, obs);
        if ((obs.type === "member.held" || obs.type === "member.unheld") && leg?.role === "customer") {
          await onHoldObserved(d, obs, scope);
          await (obs.type === "member.held" ? spanOnHeld : spanOnUnheld)(d, obs, scope);
        }
        if (obs.type === "session.ended" && session.state === "open") await onSessionEnded(d, session, interaction, { observationId: obs.id, at: obs.providerTime });
      }
    }
    // OBS-2/3: quarantine is a disposition, not application to owned state.
    // In particular, an unattributed observation MUST retain null appliedAt.
    // The receipt's quarantine removes it from the pending sweep atomically.
    if (reason === "effected") {
      await tx.update(observations).set({ appliedAt: sql`clock_timestamp()` }).where(eq(observations.id, obs.id));
      if (obs.type === "member.joined" || callbackFacts.includes(obs.type)) await d.event(obs.type, {
        ...obs.payload, legId: obs.legId, mediaSessionId: obs.mediaSessionId, admissionId: obs.admissionId,
        sequenceScopeId: obs.sequenceScopeId, sequenceInScope: obs.sequenceInScope,
      }, { tenantId: obs.tenantId, clientId: obs.clientId, interactionId: obs.interactionId, causedByObservationId: obs.id,
        routingGeneration: obs.generationsEchoed?.routingGeneration, occurredAt: obs.providerTime,
        timingQuality: obs.timingQuality, errorBoundMs: obs.errorBoundMs });
    }
    await tx.update(observationInbox).set({ state: reason === "effected" ? "applied" : "quarantined",
      appliedAt: reason === "effected" ? sql`clock_timestamp()` : null }).where(eq(observationInbox.id, receipt.id));
    if (reason !== "effected") await d.event("observation.quarantined", { observationId: obs.id, reason });
  });
}
/**
 * The provider says the room is gone — its `conference-end`, or (review F1b, `./room-ends.ts`) a read of the conference
 * finding it `completed` when that webhook was lost: the room is recorded ended, and the call with it when that room was
 * the customer's (CL-1 makes the customer's exit end it). Legs are left alone — leaving a room is not termination (AD-7),
 * and nothing here releases capacity. Without this every past call stays `live` and is offered to agents forever.
 * The caller has checked the room is still open; a read has no observation and no provider time.
 */
export async function onSessionEnded(d: Decision, session: typeof mediaSessions.$inferSelect, interaction: typeof interactions.$inferSelect,
  by: { observationId: string; at: Date | null } | { read: "conference.read" }): Promise<void> {
  const { tx } = d;
  const obsId = "observationId" in by ? by.observationId : null, at = "observationId" in by ? by.at : null;
  const scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
  await tx.update(mediaSessions).set({ state: "ended", endedAt: at ?? sql`clock_timestamp()` }).where(eq(mediaSessions.id, session.id));
  // A caller redirected to voicemail has left the room, not the call:
  // the contact then ends with their leg (`onCustomerLegEnded`).
  // Plan 03 P1: the agent's outbound room ended before the answer — nothing of ours may ring on into it.
  // (A read covers inbound calls only — review F1b — so the outbound steps below always have their observation.)
  if (session.kind === "outbound-prejoin" && interaction.state === "live" && obsId) await onOutboundRoomEnded(d, scope, obsId);
  if (session.kind === "main-customer" && interaction.state === "live" && !(await voicemailRedirectInFlight(tx, interaction.id))) {
    await tx.update(interactions).set({ state: "closed", closedAt: at ?? sql`clock_timestamp()` }).where(eq(interactions.id, interaction.id));
    await d.event("interaction.closed", { reason: "main_session_ended", mediaSessionId: session.id, ...("read" in by ? { evidence: by.read } : {}) },
      obsId ? { ...scope, causedByObservationId: obsId } : scope);
    await onInteractionClosed(d, scope);
    await classifyInteraction(d, interaction.id, obsId);
    // Review 3a I1: an answered outbound call's room ends only when its customer leaves — their call is over,
    // whether or not their own final status reaches us.
    if (interaction.direction === "outbound" && obsId) await onOutboundRoomEndedAfterAnswer(d, scope, obsId);
  }
}

/** DT C4 / DV C5: only the instance driver's deliveries feed the engine; another driver's stay pending, as evidence. */
export async function correlateInbox(owner: EngineLease): Promise<void> {
  const rows = await db.select({ id: observations.id, interactionId: observations.interactionId, legId: observations.legId }).from(observations)
    .innerJoin(observationInbox, eq(observations.inboxId, observationInbox.id))
    .innerJoin(rawPayloads, eq(rawPayloads.id, observationInbox.rawPayloadRef))
    .where(and(isNull(observations.appliedAt), eq(observationInbox.state, "pending"), eq(rawPayloads.driver, driverConfig().id),
      inArray(observations.type, ["member.joined", "leg.ended", "leg.ringing", "leg.answered", ...callbackFacts])))
    .orderBy(observationInbox.id).limit(100);
  // Review EB B1: a call's observations apply in order or not at all. One that
  // fails holds back everything after it for the same call (the next tick
  // retries from it, in order); other calls go on. Applying a leg's end
  // without the join before it would record an answered agent as lost before
  // joining, and the visit would never be answered.
  const held = new Set<string>();
  for (const row of rows) {
    const stream = row.interactionId ?? row.legId;
    if (stream && held.has(stream)) continue;
    if (!(await tickItem(owner, "observation", row.id, () => applyObservation(owner, row.id))) && stream) held.add(stream);
  }
}

/**
 * telnyx-recheck: Telnyx sends call-status only for calls on the TeXML app, so a browser leg (an agent's, a
 * lead's) that we terminated never reports its end, and the terminate's operation failed its deadline into an unresolved
 * execution every time. That leg leaving the room after our terminate was sent is the effect: the operation is effected
 * (when still timely) and the command accepted, closing any unresolved record — the leg.ended branch's rule, on the
 * evidence Telnyx does send. The leg's own state is left alone (AD-7: leaving a room is not termination).
 */
async function onTerminatedLegLeft(d: Decision, legId: string, obs: typeof observations.$inferSelect): Promise<void> {
  const sent = await d.tx.select().from(commands).where(and(sql`${commands.desiredEffect}->>'kind' = 'leg.terminate-obsolete'`,
    sql`${commands.desiredEffect}->>'legId' = ${legId}`, inArray(commands.state, ["submitted", "uncertain", "accepted"]),
    sql`EXISTS (SELECT 1 FROM command_submissions s WHERE s.command_id = ${commands.id})`)).for("update");
  for (const command of sent) {
    const [effected] = await d.tx.update(operations).set({ state: "effected", settledAt: sql`clock_timestamp()` })
      .where(and(eq(operations.id, command.operationId), inArray(operations.state, ["planned", "in_flight"]),
        sql`${operations.effectDeadline} > clock_timestamp()`)).returning({ id: operations.id });
    const commandAccepted = await acceptOnEvidence(d.tx, command.id, evidenceEntry("provider-callback", "conference-status", "participant-leave", "effect-observed"));
    await d.event(effected ? "cleanup.effected" : "cleanup.termination_observed", { operationId: command.operationId, legId, commandId: command.id,
      commandAccepted, evidence: "member.left" }, { tenantId: obs.tenantId, clientId: obs.clientId, interactionId: obs.interactionId, causedByObservationId: obs.id });
  }
  // A supervision's ending mute (5e review I1: `Muted=true` before her terminate) is there so she cannot be heard while she
  // goes; read back after she has gone (Telnyx, int_h2FuyIPmDAoPo0yu), it can never be proven — her leaving settles it.
  const mutes = await d.tx.select().from(commands).where(and(sql`${commands.desiredEffect}->>'kind' = 'member.set'`,
    sql`${commands.desiredEffect}->>'legId' = ${legId}`, sql`(${commands.desiredEffect}->>'ending')::boolean IS TRUE`,
    inArray(commands.state, ["submitted", "uncertain", "accepted"]), sql`EXISTS (SELECT 1 FROM command_submissions s WHERE s.command_id = ${commands.id})`)).for("update");
  for (const command of mutes) {
    await d.tx.update(operations).set({ state: "effected", settledAt: sql`clock_timestamp()` })
      .where(and(eq(operations.id, command.operationId), inArray(operations.state, ["planned", "in_flight"])));
    const commandAccepted = await acceptOnEvidence(d.tx, command.id, evidenceEntry("provider-callback", "conference-status", "participant-leave", "effect-observed"));
    await d.event("supervision.ending_mute_settled", { operationId: command.operationId, legId, commandId: command.id, commandAccepted, evidence: "member.left" },
      { tenantId: obs.tenantId, clientId: obs.clientId, interactionId: obs.interactionId, causedByObservationId: obs.id });
  }
}
