import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { admissions, interactions, legs, mediaSessions, resources } from "@/lib/db/schema/engine";
import { commands, operations, type ResourceExpectation } from "@/lib/db/schema/executor";
import type { observations } from "@/lib/db/schema/observations";
import { newId } from "@/lib/ids";
import { decide, type Decision } from "./decide";
import type { EngineLease } from "./lease";
import { tickItem } from "./tick-item";
import { db } from "@/lib/db/client";
import { spanOnHeld, spanOnHoldRequested, spanOnUnheld, spanOnUnholdRequested, type HoldCause } from "./hold-spans";
import { queueVisits } from "@/lib/db/schema/never-stranded";
import { getDriver } from "@/lib/driver";
import { currentMaxWait, openQueueVisit, voicemailRedirectInFlight } from "./voicemail";
import { consultHoldMutes, consultHoldsCaller, consultOnAgentLost, settleHoldingConsult } from "./consult";
import { recheckSupervisions } from "./supervise";

/** On the max-wait rails, whether or not the driver can also hold them. */
export async function requeueLostCaller(d: Decision, scope: Scope, causedByObservationId: string | null,
  cause: "agent-lost" | "hold-cap" = "agent-lost"): Promise<void> {
  const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, scope.interactionId));
  const [origin] = await d.tx.select().from(queueVisits).where(eq(queueVisits.interactionId, scope.interactionId))
    .orderBy(desc(queueVisits.enteredAt)).limit(1);
  if (origin?.state === "waiting") return; // Already queued: a second agent leg lost in the same visit.
  const [clock] = await d.tx.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
  const visitId = await openQueueVisit(d, scope, new Date(clock.at), currentMaxWait(),
    { queueId: origin?.queueId ?? undefined, cause: "rescue", orderingAt: origin ? (origin.orderingAt ?? origin.enteredAt) : interaction.startedAt });
  await d.event("interaction.rescued", { cause, visitId, queueId: origin?.queueId ?? null, ageKept: true },
    causedByObservationId ? { ...scope, causedByObservationId } : scope);
}

/**
 * Surviving an agent refresh. When the agent's member leaves a live call, one decision withdraws her admission, holds
 * the customer (hold music, not silence), re-queues them as a `rescue` visit with their age kept, and records the
 * re-attach deadline. A hold alone is unbounded, so max wait is what bounds the caller. A re-attach answers the
 * visit, and its confirmed join unholds.
 */
export const REATTACH_WINDOW_SECONDS = 45;
const HOLD_EFFECT_SECONDS = 30;

type Observation = typeof observations.$inferSelect;
type Scope = { tenantId: string; clientId: string; interactionId: string };

/**
 * Never an outbound call's customer still ringing in the agent's own room (`outbound-prejoin`): there is nobody to
 * hold, unhold or rescue yet.
 */
async function customerIn(d: Decision, mediaSessionId: string) {
  const [row] = await d.tx.select({ leg: legs, admission: admissions }).from(admissions).innerJoin(legs, eq(legs.id, admissions.legId))
    .innerJoin(mediaSessions, and(eq(mediaSessions.id, admissions.mediaSessionId), eq(mediaSessions.kind, "main-customer")))
    .where(and(eq(admissions.mediaSessionId, mediaSessionId), eq(admissions.role, "customer"), eq(admissions.state, "admitted"))).limit(1);
  return row;
}

export async function holdCommand(d: Decision, scope: Scope, legId: string, mediaSessionId: string, hold: boolean, causedByObservationId: string | null,
  cause: HoldCause = "reattach", requestedBy: string | null = null, requestedByAdmissionId: string | null = null): Promise<{ commandId: string; operationId: string }> {
  const { tx } = d;
  const [resource] = await tx.select().from(resources).where(eq(resources.id, legId));
  const expectations = await d.revise([{ resourceId: legId, kind: "leg", observedRevision: resource.currentRevision, barrierSeq: resource.barrierSeq }]);
  const operationId = newId("opr"), commandId = newId("cmd");
  // Last intent wins: an earlier hold or unhold never sent is cancelled, so the two are never sent out of order. Only
  // on a read-after-write driver: Twilio keeps ordered dispatch, because an unhold of a caller who is not held sends no
  // event and its operation could never be effected.
  if (getDriver().holdEvidence === "read-after-write") {
    const stale = await tx.update(commands).set({ state: "cancelled", failureReason: "superseded_by_later_hold_intent", settledAt: sql`clock_timestamp()` })
      .where(and(eq(commands.interactionId, scope.interactionId), eq(commands.state, "pending"),
        sql`${commands.desiredEffect}->>'kind' = 'member.hold' AND ${commands.desiredEffect}->>'legId' = ${legId}`,
        sql`NOT EXISTS (SELECT 1 FROM command_submissions s WHERE s.command_id = ${commands.id})`))
      .returning({ id: commands.id, operationId: commands.operationId });
    for (const c of stale) {
      await tx.update(operations).set({ state: "cancelled", failureReason: "superseded_by_later_hold_intent", settledAt: sql`clock_timestamp()` })
        .where(and(eq(operations.id, c.operationId), inArray(operations.state, ["planned", "in_flight"])));
      await d.event("customer.hold_superseded", { commandId: c.id, operationId: c.operationId, supersededBy: commandId, legId }, scope);
    }
  }
  // Where the provider sends no hold event, the declared effect is the participant read back after the update.
  const byRead = getDriver().holdEvidence === "read-after-write" ? ".read" : "";
  await tx.insert(operations).values({ id: operationId, ...scope, kind: hold ? "hold-customer" : "unhold-customer",
    effectObservation: (hold ? "member.held" : "member.unheld") + byRead, effectDeadline: sql`clock_timestamp() + ${HOLD_EFFECT_SECONDS} * interval '1 second'` });
  // Convergent: holding a held member (or unholding an unheld one) is the same
  // state, so a repeat is harmless. Ordered by decision sequence at the fence,
  // so an unhold cannot overtake the hold it answers.
  await tx.insert(commands).values({ id: commandId, operationId, ...scope, resourceId: legId,
    affectedResources: expectations.map(r => r.resourceId), resourceExpectations: expectations, fenceClass: "epoch-only",
    leaderEpoch: d.leaderEpoch, decisionSeq: d.seq, decisionOrdinal: d.ordinal(), routingGeneration: null, agentSessionGeneration: null,
    campaignEpoch: null, claimId: null, reservationRefs: [], attemptId: null, deadlineTokenId: null, policyRef: null, dependsOn: [],
    deadline: sql`clock_timestamp() + ${HOLD_EFFECT_SECONDS} * interval '1 second'`,
    // An agent's own Hold names the admission it was asked on, so that admission's join never lifts it (`onAgentJoined`).
    desiredEffect: { kind: "member.hold", hold, legId, mediaSessionId, ...(requestedByAdmissionId ? { requestedByAdmissionId } : {}),
      // Where a hold alone does not cut a caller off, a consult's hold also mutes them, and every unhold unmutes.
      ...(consultHoldMutes() ? { mute: hold && cause === "consult" } : {}) },
    effectClass: "convergent", conflictClass: "ordinary", priority: "normal", capabilityRefs: [] });
  await d.event(hold ? "customer.hold_requested" : "customer.unhold_requested", { commandId, operationId, legId },
    causedByObservationId ? { ...scope, causedByObservationId } : scope);
  if (hold) await spanOnHoldRequested(d, scope, legId, operationId, commandId, cause, requestedBy);
  else await spanOnUnholdRequested(d, scope, legId, operationId, commandId);
  return { commandId, operationId };
}

/**
 * A caller hanging up ends the room, and the provider posts every member's leave and the room's end on separate
 * webhooks in no fixed order. So this reads every fact the room has RECEIVED, applied or not. True = the call is
 * ending: nobody is to be held, re-queued or rescued.
 */
export async function roomEnding(d: Decision, mediaSessionId: string, customerLegId: string): Promise<boolean> {
  const [row] = await d.tx.execute<{ yes: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM observations o WHERE o.leg_id = ${customerLegId}
      AND o.type IN ('member.left', 'leg.ended', 'dial.ended'))
    OR EXISTS (SELECT 1 FROM observations o WHERE o.media_session_id = ${mediaSessionId} AND (o.type = 'session.ended'
      OR (o.type = 'member.left' AND o.payload->>'providerReason' IN ('moderator_ended_conference', 'conference_ended_via_api')))) AS yes`);
  return row.yes === true;
}

/** `obs.id` is null when a read of the agent's participant found them gone, not a `member.left`. */
export async function onAgentLeft(d: Decision, obs: Pick<Observation, "admissionId" | "legId"> & { id: string | null }, scope: Scope): Promise<void> {
  const { tx } = d;
  const [admission] = obs.admissionId ? await tx.select().from(admissions).where(eq(admissions.id, obs.admissionId)).for("update") : [];
  if (!admission || admission.role !== "agent" || admission.state !== "admitted") return;
  await tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` }).where(eq(admissions.id, admission.id));
  await recheckSupervisions(d, scope.interactionId, "agent.left");
  const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, scope.interactionId)).for("update");
  const [room] = await tx.select().from(mediaSessions).where(eq(mediaSessions.id, admission.mediaSessionId));
  const customer = interaction?.state === "live" && room?.state === "open" ? await customerIn(d, room.id) : undefined;
  if (!customer) return;
  // Her leave because the caller's exit ended the room, applied before the caller's own: the call is ending; never hold
  // or re-queue a caller who has gone.
  const caused = obs.id ? { ...scope, causedByObservationId: obs.id } : scope;
  if (await roomEnding(d, room.id, customer.leg.id)) {
    await d.event("agent.left_with_room", { legId: obs.legId }, caused);
    return;
  }
  if (await consultOnAgentLost(d, scope, obs.legId, obs.id)) return;
  if (getDriver().holdsMembers) await holdCommand(d, scope, customer.leg.id, room.id, true, obs.id);
  await requeueLostCaller(d, scope, obs.id);
  const [clock] = await tx.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
  await d.event("interaction.orphaned", { legId: obs.legId, reattachWindowSeconds: REATTACH_WINDOW_SECONDS,
    reattachDeadline: new Date(new Date(clock.at).getTime() + REATTACH_WINDOW_SECONDS * 1000).toISOString(), deadlineAnchorKind: "applied-at" },
    caused);
}

/** She pressed Hold on this admission, or while a re-attach or transfer hold was already standing (`hold.adopted`). */
export async function holdAskedOn(d: Decision, interactionId: string, operationId: string, admissionId: string): Promise<boolean> {
  const [row] = await d.tx.execute<{ yes: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM commands c WHERE c.operation_id = ${operationId}
      AND c.desired_effect->>'requestedByAdmissionId' = ${admissionId})
    OR EXISTS (SELECT 1 FROM call_events e WHERE e.interaction_id = ${interactionId} AND e.type = 'hold.adopted'
      AND e.payload->>'operationId' = ${operationId} AND e.payload->>'admissionId' = ${admissionId}) AS yes`);
  return row.yes === true;
}

/**
 * Unhold the customer if a hold covered the gap with no agent. Never the joining agent's own Hold: a console shows
 * the call before `member.joined` is applied, so an agent may have pressed Hold already. A hold asked on an earlier
 * admission is still lifted.
 */
export async function onAgentJoined(d: Decision, mediaSessionId: string, scope: Scope, causedByObservationId: string | null,
  joiningAdmissionId: string | null = null): Promise<void> {
  const customer = await customerIn(d, mediaSessionId);
  if (!customer) return;
  const [latest] = await d.tx.select().from(operations).where(and(eq(operations.interactionId, scope.interactionId),
    inArray(operations.kind, ["hold-customer", "unhold-customer"]))).orderBy(desc(operations.createdAt), desc(operations.id)).limit(1);
  if (latest?.kind !== "hold-customer") return;
  // The caller is on a consult's hold: the colleague joining, or the originator re-attaching, never lifts it.
  if (await consultHoldsCaller(d, scope.interactionId)) return;
  if (joiningAdmissionId && await holdAskedOn(d, scope.interactionId, latest.id, joiningAdmissionId)) {
    await d.event("hold.kept_on_join", { operationId: latest.id, admissionId: joiningAdmissionId, legId: customer.leg.id },
      causedByObservationId ? { ...scope, causedByObservationId } : scope);
    return;
  }
  await holdCommand(d, scope, customer.leg.id, mediaSessionId, false, causedByObservationId);
}

export async function onHoldObserved(d: Decision, obs: Observation, scope: Scope): Promise<void> {
  const kind = obs.type === "member.held" ? "hold-customer" : "unhold-customer";
  const open = await d.tx.select().from(operations).where(and(eq(operations.interactionId, scope.interactionId), eq(operations.kind, kind),
    inArray(operations.state, ["planned", "in_flight"]), sql`effect_deadline > clock_timestamp()`)).for("update");
  for (const operation of open) {
    const [command] = await d.tx.select().from(commands).where(eq(commands.operationId, operation.id));
    if (command?.desiredEffect.legId !== obs.legId) continue;
    await d.tx.update(operations).set({ state: "effected", settledAt: sql`clock_timestamp()` }).where(eq(operations.id, operation.id));
    // The provider's confirmation settles THIS command too: a REST timeout left it `uncertain`, and an uncertain
    // predecessor on the customer leg would fence out the unhold, leaving the caller on hold with the agent back.
    await d.tx.update(commands).set({ state: "accepted", failureReason: null, settledAt: sql`clock_timestamp()` })
      .where(and(eq(commands.id, command.id), inArray(commands.state, ["submitted", "uncertain"])));
    await d.event("operation.effected", { operationId: operation.id, commandId: command.id, evidence: obs.type }, { ...scope, causedByObservationId: obs.id });
  }
  if (obs.type === "member.held") await settleHoldingConsult(d, scope.interactionId);
}

/**
 * The participant read back after our update: the effect evidence a hold event is on Twilio. `heldAt` stays null, as
 * there is no provider instant. The caller moves the command itself and calls this only when it did, so one read
 * settles one hold, once.
 */
export async function onHoldRead(d: Decision, command: typeof commands.$inferSelect,
  source: "executor-read-after-write" | "rn8-lookup" | "hold-event-missing-read"): Promise<void> {
  const scope = { tenantId: command.tenantId, clientId: command.clientId!, interactionId: command.interactionId! };
  const hold = command.desiredEffect.hold === true, legId = String(command.desiredEffect.legId);
  const [effected] = await d.tx.update(operations).set({ state: "effected", settledAt: sql`clock_timestamp()` })
    .where(and(eq(operations.id, command.operationId), inArray(operations.state, ["planned", "in_flight"]), sql`effect_deadline > clock_timestamp()`))
    .returning({ id: operations.id });
  if (effected) await d.event("operation.effected", { operationId: command.operationId, commandId: command.id, evidence: hold ? "member.held.read" : "member.unheld.read" }, scope);
  await d.event(hold ? "member.held" : "member.unheld", { legId, mediaSessionId: command.desiredEffect.mediaSessionId, commandId: command.id,
    evidence: "read-after-write", source, lateForOperation: !effected }, scope);
  await (hold ? spanOnHeld : spanOnUnheld)(d, { id: null, legId, providerTime: null }, scope);
  if (hold && effected) await settleHoldingConsult(d, scope.interactionId);
}

/**
 * A new claim of authority removes the previous generation's legs. A console on a call stops polling, so the claim
 * itself withdraws each live admission, ends that leg, and holds the customer as a lost agent would.
 */
export async function supersedeAgentLegs(d: Decision, oldSessionId: string): Promise<void> {
  const { tx } = d;
  const rows = await tx.select({ admission: admissions, interaction: interactions }).from(admissions)
    .innerJoin(legs, eq(legs.id, admissions.legId)).innerJoin(interactions, eq(interactions.id, admissions.interactionId))
    .where(and(eq(legs.agentSessionId, oldSessionId), eq(admissions.role, "agent"), eq(admissions.state, "admitted"))).for("update");
  for (const { admission, interaction } of rows) {
    const scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
    await tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` }).where(eq(admissions.id, admission.id));
    if (interaction.state !== "live") continue;
    await recheckSupervisions(d, interaction.id, "agent.superseded");
    const legId = admission.legId!;
    const { commandId, operationId } = await queueTermination(d, scope, legId);
    await d.event("agent.superseded", { commandId, operationId, legId, agentSessionId: oldSessionId }, scope);
    const [room] = await tx.select().from(mediaSessions).where(eq(mediaSessions.id, admission.mediaSessionId));
    const customer = room?.state === "open" ? await customerIn(d, room.id) : undefined;
    if (!customer) continue;
    if (await consultOnAgentLost(d, scope, legId, null)) continue;
    if (getDriver().holdsMembers) await holdCommand(d, scope, customer.leg.id, room.id, true, null);
    await requeueLostCaller(d, scope, null);
    const [clock] = await tx.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
    await d.event("interaction.orphaned", { legId, reattachWindowSeconds: REATTACH_WINDOW_SECONDS,
      reattachDeadline: new Date(new Date(clock.at).getTime() + REATTACH_WINDOW_SECONDS * 1000).toISOString(), deadlineAnchorKind: "applied-at",
      cause: "superseded" }, scope);
  }
}

/** The caller has already withdrawn the admission: the executor refuses to end a still-admitted leg. */
/**
 * A termination that is still `pending` past its deadline was never sent (no submission) and never will be, yet it
 * holds the leg against any later command. Retire it so a fresh termination can be dispatched.
 */
export async function retireExpiredTerminations(d: Decision, legId: string): Promise<void> {
  await d.tx.execute(sql`UPDATE commands SET state = 'failed', failure_reason = 'dispatch_deadline_expired', settled_at = clock_timestamp()
    WHERE desired_effect->>'kind' = 'leg.terminate-obsolete' AND desired_effect->>'legId' = ${legId} AND state = 'pending'
      AND deadline <= clock_timestamp() AND NOT EXISTS (SELECT 1 FROM command_submissions s WHERE s.command_id = commands.id)`);
}
/**
 * `revised`: the leg's expectations a preemptive command of this same decision already took: a resource is revised
 * once per decision.
 */
export async function queueTermination(d: Decision, scope: Scope, legId: string, revised?: ResourceExpectation[]): Promise<{ commandId: string; operationId: string }> {
  const { tx } = d;
  const [resource] = await tx.select().from(resources).where(eq(resources.id, legId));
  const expectations = revised ?? await d.revise([{ resourceId: legId, kind: "leg", observedRevision: resource.currentRevision, barrierSeq: resource.barrierSeq }], true);
  const operationId = newId("opr"), commandId = newId("cmd");
  await tx.insert(operations).values({ id: operationId, ...scope, kind: "terminate-obsolete-leg", effectObservation: "leg.ended",
    effectDeadline: sql`clock_timestamp() + interval '60 seconds'` });
  await tx.insert(commands).values({ id: commandId, operationId, ...scope, resourceId: legId,
    affectedResources: expectations.map(r => r.resourceId), resourceExpectations: expectations, fenceClass: "epoch-only",
    leaderEpoch: d.leaderEpoch, decisionSeq: d.seq, decisionOrdinal: d.ordinal(), routingGeneration: null, agentSessionGeneration: null,
    campaignEpoch: null, claimId: null, reservationRefs: [], attemptId: null, deadlineTokenId: null, policyRef: null, dependsOn: [],
    deadline: sql`clock_timestamp() + interval '30 seconds'`, desiredEffect: { kind: "leg.terminate-obsolete", legId },
    effectClass: "convergent", conflictClass: "ordinary", priority: "preemptive", capabilityRefs: [] });
  return { commandId, operationId };
}

/**
 * A termination decided while dispatch is closed can lapse unsent. An agent leg withdrawn from every admission, still
 * up and not confirmed out of the room, whose terminations have all ended with one never sent, is queued for
 * termination again: her old device must not stay in the caller's room.
 */
export async function sweepUnsentTerminations(owner: EngineLease): Promise<void> {
  const due = await db.execute<{ leg_id: string }>(sql`SELECT l.id AS leg_id FROM legs l
    JOIN interactions i ON i.id = l.interaction_id AND i.state = 'live'
    WHERE l.role = 'agent' AND l.state <> 'ended'
      AND NOT EXISTS (SELECT 1 FROM admissions a WHERE a.leg_id = l.id AND a.state = 'admitted')
      AND EXISTS (SELECT 1 FROM commands c WHERE c.desired_effect->>'kind' = 'leg.terminate-obsolete' AND c.desired_effect->>'legId' = l.id
        AND c.state = 'failed' AND NOT EXISTS (SELECT 1 FROM command_submissions s WHERE s.command_id = c.id))
      AND NOT EXISTS (SELECT 1 FROM commands c WHERE c.desired_effect->>'kind' = 'leg.terminate-obsolete' AND c.desired_effect->>'legId' = l.id
        AND c.state NOT IN ('failed', 'cancelled'))
      AND NOT EXISTS (SELECT 1 FROM observations o WHERE o.leg_id = l.id AND o.type = 'member.left' AND o.applied_at IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM call_events e WHERE e.interaction_id = l.interaction_id AND e.type = 'agent.left_by_read' AND e.payload->>'legId' = l.id)
    ORDER BY l.started_at LIMIT 20`);
  for (const row of due) await tickItem(owner, "agent-terminate-unsent", row.leg_id, () => decide(owner, async d => {
    const [leg] = await d.tx.select().from(legs).where(eq(legs.id, row.leg_id)).for("update");
    if (!leg || leg.state === "ended" || !leg.interactionId) return;
    const [open] = await d.tx.execute(sql`SELECT 1 FROM commands WHERE desired_effect->>'kind' = 'leg.terminate-obsolete'
      AND desired_effect->>'legId' = ${leg.id} AND state NOT IN ('failed', 'cancelled') LIMIT 1`);
    if (open) return;
    const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, leg.interactionId));
    if (interaction?.state !== "live") return;
    const scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
    const { commandId, operationId } = await queueTermination(d, scope, leg.id);
    await d.event("agent.terminate_resent", { legId: leg.id, commandId, operationId, reason: "unsent_termination_lapsed" }, scope);
  }));
}

/**
 * A lost agent's hold, or the re-attach's unhold, decided while dispatch is closed can lapse unsent, leaving the
 * caller in silence or on hold music with the agent back. The latest one that failed with no submission is decided
 * again until it is sent. Not while a voicemail redirect may be taking the caller out.
 */
export async function sweepUnsentHolds(owner: EngineLease): Promise<void> {
  const lapsed = sql`o.kind IN ('hold-customer', 'unhold-customer') AND o.state = 'failed' AND c.state = 'failed'
    AND NOT EXISTS (SELECT 1 FROM command_submissions x WHERE x.command_id = c.id)
    AND NOT EXISTS (SELECT 1 FROM operations n WHERE n.interaction_id = o.interaction_id AND n.kind IN ('hold-customer', 'unhold-customer')
      AND (n.created_at, n.id) > (o.created_at, o.id))
    AND EXISTS (SELECT 1 FROM hold_spans h WHERE h.leg_id = c.desired_effect->>'legId' AND h.closed_at IS NULL AND h.cause = 'reattach')`;
  const due = await db.execute<{ operation_id: string }>(sql`SELECT o.id AS operation_id FROM operations o
    JOIN interactions i ON i.id = o.interaction_id AND i.state = 'live' JOIN commands c ON c.operation_id = o.id
    WHERE ${lapsed} ORDER BY o.created_at LIMIT 20`);
  for (const row of due) await tickItem(owner, "hold-unsent", row.operation_id, () => decide(owner, async d => {
    const [still] = await d.tx.execute<{ id: string }>(sql`SELECT c.id FROM operations o JOIN commands c ON c.operation_id = o.id
      WHERE o.id = ${row.operation_id} AND ${lapsed} FOR UPDATE OF o`);
    if (!still) return;
    const [command] = await d.tx.select().from(commands).where(eq(commands.id, still.id));
    const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, command.interactionId!)).for("update");
    if (interaction?.state !== "live" || await voicemailRedirectInFlight(d.tx, interaction.id)) return;
    const mediaSessionId = String(command.desiredEffect.mediaSessionId);
    const [room] = await d.tx.select().from(mediaSessions).where(eq(mediaSessions.id, mediaSessionId));
    const customer = room?.state === "open" ? await customerIn(d, room.id) : undefined;
    if (!customer || customer.leg.id !== command.desiredEffect.legId) return;
    const scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
    const hold = command.desiredEffect.hold === true;
    const resent = await holdCommand(d, scope, customer.leg.id, room.id, hold, null);
    await d.event("customer.hold_resent", { hold, legId: customer.leg.id, lapsedOperationId: row.operation_id, ...resent, reason: "unsent_hold_lapsed" }, scope);
  }));
}

/**
 * An admission withdrawn before its join was confirmed can still land: its join document was already handed over. Its
 * leg is ended, or that agent could sit in the caller's room with no admission. One termination per leg.
 */
export async function terminateWithdrawnAgentLegs(d: Decision, scope: Scope, admissionIds: string[]): Promise<void> {
  for (const admissionId of admissionIds) {
    const [row] = await d.tx.select({ leg: legs }).from(admissions).innerJoin(legs, eq(legs.id, admissions.legId))
      .where(and(eq(admissions.id, admissionId), eq(admissions.role, "agent")));
    if (!row || row.leg.state === "ended") continue;
    const [queued] = await d.tx.execute(sql`SELECT 1 FROM commands WHERE desired_effect->>'kind' = 'leg.terminate-obsolete'
      AND desired_effect->>'legId' = ${row.leg.id} AND state NOT IN ('failed', 'cancelled') LIMIT 1`);
    if (queued) continue;
    const { commandId, operationId } = await queueTermination(d, scope, row.leg.id);
    await d.event("agent.withdrawn_leg_terminating", { commandId, operationId, legId: row.leg.id, admissionId }, scope);
  }
}

/**
 * A room is still occupied by a withdrawn agent until the provider confirms that member LEFT, so no new agent is
 * offered, accepted or joined until then. "Confirmed in" includes a join proven by a read, and "confirmed out" a read
 * that found her gone: a lost leave must not shut the room.
 */
export const departingAgentSql = (mediaSessionIdColumn: unknown) => sql`EXISTS (SELECT 1 FROM legs l
  JOIN admissions a ON a.leg_id = l.id AND a.role = 'agent' AND a.state <> 'admitted'
  WHERE a.media_session_id = ${mediaSessionIdColumn} AND l.state <> 'ended'
    AND ${agentJoinedSql(sql`l.id`, sql`a.operation_id`)}
    AND NOT EXISTS (SELECT 1 FROM observations o WHERE o.leg_id = l.id AND o.type = 'member.left' AND o.applied_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM call_events e WHERE e.interaction_id = a.interaction_id AND e.type = 'agent.left_by_read' AND e.payload->>'legId' = l.id))`;
export const agentJoinedSql = (legId: unknown, operationId: unknown) => sql`(EXISTS (SELECT 1 FROM observations o WHERE o.leg_id = ${legId}
    AND o.type = 'member.joined' AND o.applied_at IS NOT NULL)
  OR EXISTS (SELECT 1 FROM operations jo WHERE jo.id = ${operationId} AND jo.state = 'effected'))`;
export async function agentStillDeparting(d: Decision, mediaSessionId: string): Promise<boolean> {
  const [row] = await d.tx.execute<{ busy: boolean }>(sql`SELECT ${departingAgentSql(mediaSessionId)} AS busy`);
  return row.busy === true;
}
