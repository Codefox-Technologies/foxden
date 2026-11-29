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

/** E0 A2 / E3 A1: a caller who lost their agent goes back in the queue, on the max-wait rails,
 * whether or not the driver can also hold them. `hold-cap`: the agent's hold outlasted `HOLD_CAP_SECONDS`. */
export async function requeueLostCaller(d: Decision, scope: Scope, causedByObservationId: string | null,
  cause: "agent-lost" | "hold-cap" = "agent-lost"): Promise<void> {
  const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, scope.interactionId));
  const [origin] = await d.tx.select().from(queueVisits).where(eq(queueVisits.interactionId, scope.interactionId))
    .orderBy(desc(queueVisits.enteredAt)).limit(1);
  if (origin?.state === "waiting") return; // already queued (a second agent leg lost in the same visit)
  const [clock] = await d.tx.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
  const visitId = await openQueueVisit(d, scope, new Date(clock.at), currentMaxWait(),
    { queueId: origin?.queueId ?? undefined, cause: "rescue", orderingAt: origin ? (origin.orderingAt ?? origin.enteredAt) : interaction.startedAt });
  await d.event("interaction.rescued", { cause, visitId, queueId: origin?.queueId ?? null, ageKept: true },
    causedByObservationId ? { ...scope, causedByObservationId } : scope);
}

/**
 * Surviving an agent refresh (`05` v3 SP-4, `02` v4 OR-1/OR-4) — the M0 spike
 * that experiment E6 measures.
 *
 * When the agent's member leaves the customer's room while the call is live,
 * the customer would otherwise sit in a started conference hearing silence.
 * So, in the decision that applies that `member.left`:
 *
 *  - the agent's admission is withdrawn (`refused`): it no longer authorises
 *    anyone, and the call becomes offerable again, to a reloaded console at
 *    its next generation with a fresh token (SP-4);
 *  - the customer is put on participant hold (Twilio's hold music), as a
 *    command the executor dispatches — within SP-4's 2 s on the worker's 1 s
 *    tick;
 *  - `interaction.orphaned` records the 45 s re-attach deadline, armed from
 *    this observation's `appliedAt` on the engine clock (OR-1).
 *
 * When an agent's join is next confirmed, the customer is unheld.
 *
 * M0 simplifications, stated: hold lifts on the agent's confirmed join, not on
 * `member.ready` for both members (MD-1's readiness signal does not exist yet);
 * nothing acts when the 45 s deadline passes (the orphan action is M1). What
 * bounds the caller is the queue's max wait (E3 A1, below), not that window.
 *
 * Review E0 A2: on a driver that cannot hold (`VoiceDriver.holdsMembers`,
 * Telnyx until slice 4) a hold would be a command nothing sends, and the
 * caller would sit in a started room with nothing ever moving them on. So
 * there the caller is put back in the queue instead — a `rescue` visit, the
 * same re-queue TX-2 uses when a transferee leaves, with the queue's own max
 * wait and the call's age kept. A console that re-attaches answers the visit
 * (`markVisitAnswered`); if none does, the max-wait sweep redirects the caller
 * to the voicemail document exactly as any waiting caller (MW-1). The caller
 * hears silence, not hold music, while it waits — bounded, not solved.
 *
 * Telnyx slice 4: Telnyx holds (`holdsMembers: true`), so a lost agent there
 * holds the caller exactly as on Twilio, proven by reading the participant
 * back (`onHoldRead`).
 *
 * Review E3 A1 (both drivers): a hold alone is unbounded — the caller would
 * hear hold music until they hang up or the leg's 4 h time limit if nobody
 * comes back (a closed tab, a sleeping laptop, the only agent gone). So a lost
 * or superseded agent now holds the caller AND re-queues them (the `rescue`
 * visit above): hold music while they wait, and the queue's max wait → the
 * voicemail document if no console answers the visit. A re-attach answers it
 * (`markVisitAnswered`) and its confirmed join unholds, as before. This
 * replaces the M0 simplification above ("nothing acts") and slice 4's
 * re-queue-only-on-an-unproven-hold fallback (`onHoldFailed`, removed).
 */
export const REATTACH_WINDOW_SECONDS = 45;
export const HOLD_EFFECT_SECONDS = 30;

type Observation = typeof observations.$inferSelect;
type Scope = { tenantId: string; clientId: string; interactionId: string };

/** The admitted customer of a caller's room. Plan 03 P1: never an outbound call's customer still ringing in the agent's
 * own room (`outbound-prejoin`) — there is nobody to hold, unhold or rescue yet; `sweepOutbound` ends that leg. */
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
  // Review E3 B2: last intent wins. On a read-after-write driver an earlier
  // hold/unhold of this leg that was never sent is superseded by this one:
  // cancelled, with its operation, so the two are never sent out of intent
  // order and nothing waits on the stale one. (The read-back proves whatever
  // state this command asks for, so sending it alone is enough. Twilio keeps
  // ordered dispatch: an unhold of a caller who is not held sends no event
  // there, and its operation could never be effected.)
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
  // DR G2: where the provider sends no hold event, the declared effect is the participant read back after the update.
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
    // Reliability A: an agent's own Hold names the admission it was asked on, so that admission's join never lifts it (`onAgentJoined`).
    desiredEffect: { kind: "member.hold", hold, legId, mediaSessionId, ...(requestedByAdmissionId ? { requestedByAdmissionId } : {}),
      // Stage 5c: where a hold alone does not cut a caller off, a consult's hold also mutes them, and every unhold unmutes.
      ...(consultHoldMutes() ? { mute: hold && cause === "consult" } : {}) },
    effectClass: "convergent", conflictClass: "ordinary", priority: "normal", capabilityRefs: [] });
  await d.event(hold ? "customer.hold_requested" : "customer.unhold_requested", { commandId, operationId, legId },
    causedByObservationId ? { ...scope, causedByObservationId } : scope);
  // SQL 0011: every hold of the customer is a span, whoever asked for it.
  if (hold) await spanOnHoldRequested(d, scope, legId, operationId, commandId, cause, requestedBy);
  else await spanOnUnholdRequested(d, scope, legId, operationId, commandId);
  return { commandId, operationId };
}

/**
 * 5f review I2 / M7: has the room already said it is ending? A caller hanging up ends the room (only the customer's
 * member ends it on exit), and the provider then posts every other member's leave, the caller's leave and call status,
 * and the room's end on separate webhooks, in no fixed order (5f's Twilio runs: the outside party's leave applied 56 and
 * 76 ms before the caller's). So a member leaving is judged by every fact the room has RECEIVED, applied or not: the
 * caller's own leave, call end or Dial end; the room's end; or any member's leave whose reason says the room was ended
 * (Twilio's `moderator_ended_conference` — the customer is the only member that ends it — or `conference_ended_via_api`;
 * Telnyx gives no reason). True = the call is ending: nobody is to be held, re-queued or rescued.
 */
export async function roomEnding(d: Decision, mediaSessionId: string, customerLegId: string): Promise<boolean> {
  const [row] = await d.tx.execute<{ yes: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM observations o WHERE o.leg_id = ${customerLegId}
      AND o.type IN ('member.left', 'leg.ended', 'dial.ended'))
    OR EXISTS (SELECT 1 FROM observations o WHERE o.media_session_id = ${mediaSessionId} AND (o.type = 'session.ended'
      OR (o.type = 'member.left' AND o.payload->>'providerReason' IN ('moderator_ended_conference', 'conference_ended_via_api')))) AS yes`);
  return row.yes === true;
}

/** An agent member left a live room: withdraw it, hold the customer, arm the window. Stage 5e: and the monitoring
 * scope recheck — a whisper to the agent who left drops to listen. Full review I-2: `obs.id` is null when a read of
 * her participant found her gone (`./agent-legs.ts`), not a `member.left`. */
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
  // 5f review M7: her leave because the caller's exit ended the room, applied before the caller's own — the call is
  // ending; never hold or re-queue a caller who has gone.
  const caused = obs.id ? { ...scope, causedByObservationId: obs.id } : scope;
  if (await roomEnding(d, room.id, customer.leg.id)) {
    await d.event("agent.left_with_room", { legId: obs.legId }, caused);
    return;
  }
  // Stage 5c: another agent is on the call by design (a consult or three-way) — the consult decides what follows.
  if (await consultOnAgentLost(d, scope, obs.legId, obs.id)) return;
  if (getDriver().holdsMembers) await holdCommand(d, scope, customer.leg.id, room.id, true, obs.id);
  await requeueLostCaller(d, scope, obs.id);
  const [clock] = await tx.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
  await d.event("interaction.orphaned", { legId: obs.legId, reattachWindowSeconds: REATTACH_WINDOW_SECONDS,
    reattachDeadline: new Date(new Date(clock.at).getTime() + REATTACH_WINDOW_SECONDS * 1000).toISOString(), deadlineAnchorKind: "applied-at" },
    caused);
}

/**
 * Did the agent on this admission ask for this hold — pressed Hold on it (`holdCall` names the admission on the
 * command), or pressed Hold while a re-attach or transfer hold was already standing (`hold.adopted`)?
 */
export async function holdAskedOn(d: Decision, interactionId: string, operationId: string, admissionId: string): Promise<boolean> {
  const [row] = await d.tx.execute<{ yes: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM commands c WHERE c.operation_id = ${operationId}
      AND c.desired_effect->>'requestedByAdmissionId' = ${admissionId})
    OR EXISTS (SELECT 1 FROM call_events e WHERE e.interaction_id = ${interactionId} AND e.type = 'hold.adopted'
      AND e.payload->>'operationId' = ${operationId} AND e.payload->>'admissionId' = ${admissionId}) AS yes`);
  return row.yes === true;
}

/**
 * An agent's join was confirmed: unhold the customer if a hold is standing — the re-attach or transfer hold that
 * covered the gap with no agent (SP-4, TX-6). Reliability A: never the joining agent's own Hold. A console shows the
 * call as soon as its leg connects, which can be seconds before `member.joined` is applied (4.4 s on the spike),
 * and an agent who pressed Hold in that window was silently resumed by her own join. A hold she asked for on THIS
 * admission stands; she resumes it. A hold asked on an earlier admission (the sender of a transfer, her own console
 * before a reload or a dropped leg, an agent the cap took the call from) is still lifted, as before.
 */
export async function onAgentJoined(d: Decision, mediaSessionId: string, scope: Scope, causedByObservationId: string | null,
  joiningAdmissionId: string | null = null): Promise<void> {
  const customer = await customerIn(d, mediaSessionId);
  if (!customer) return;
  const [latest] = await d.tx.select().from(operations).where(and(eq(operations.interactionId, scope.interactionId),
    inArray(operations.kind, ["hold-customer", "unhold-customer"]))).orderBy(desc(operations.createdAt), desc(operations.id)).limit(1);
  if (latest?.kind !== "hold-customer") return;
  // Stage 5c: the caller is on a consult's hold — the colleague joining, or the originator re-attaching, never lifts it.
  if (await consultHoldsCaller(d, scope.interactionId)) return;
  if (joiningAdmissionId && await holdAskedOn(d, scope.interactionId, latest.id, joiningAdmissionId)) {
    await d.event("hold.kept_on_join", { operationId: latest.id, admissionId: joiningAdmissionId, legId: customer.leg.id },
      causedByObservationId ? { ...scope, causedByObservationId } : scope);
    return;
  }
  await holdCommand(d, scope, customer.leg.id, mediaSessionId, false, causedByObservationId);
}

/** member.held / member.unheld for the customer: the provider's confirmation of our hold command. */
export async function onHoldObserved(d: Decision, obs: Observation, scope: Scope): Promise<void> {
  const kind = obs.type === "member.held" ? "hold-customer" : "unhold-customer";
  const open = await d.tx.select().from(operations).where(and(eq(operations.interactionId, scope.interactionId), eq(operations.kind, kind),
    inArray(operations.state, ["planned", "in_flight"]), sql`effect_deadline > clock_timestamp()`)).for("update");
  for (const operation of open) {
    const [command] = await d.tx.select().from(commands).where(eq(commands.operationId, operation.id));
    if (command?.desiredEffect.legId !== obs.legId) continue;
    await d.tx.update(operations).set({ state: "effected", settledAt: sql`clock_timestamp()` }).where(eq(operations.id, operation.id));
    // `C0` A: the provider's confirmation settles THIS cycle's command too. A
    // REST timeout left it `uncertain`, and an uncertain predecessor on the
    // customer leg would fence out the unhold that answers it — the caller
    // would stay on hold with the agent back. Submission evidence is untouched.
    await d.tx.update(commands).set({ state: "accepted", failureReason: null, settledAt: sql`clock_timestamp()` })
      .where(and(eq(commands.id, command.id), inArray(commands.state, ["submitted", "uncertain"])));
    await d.event("operation.effected", { operationId: operation.id, commandId: command.id, evidence: obs.type }, { ...scope, causedByObservationId: obs.id });
  }
  // Review C2: an ask waiting for this hold goes out now (or never, if it failed).
  if (obs.type === "member.held") await settleHoldingConsult(d, scope.interactionId);
}

/**
 * Telnyx slice 4 (DR G2, driver `holdEvidence: read-after-write`): the
 * participant read back after our update says `hold` is what this command
 * asked for. That read is the effect evidence the provider's hold event is on
 * Twilio, and settles the same things `onHoldObserved` + the span do: the
 * operation (only while its deadline stands, as an event would), the hold span
 * (confirmed at the read — `heldAt` stays null, there is no provider instant)
 * and a `member.held` / `member.unheld` in the log, marked as read evidence
 * with unknown timing. The caller moves the command itself (submitted →
 * accepted for the executor's own read, `acceptOnEvidence` for RN-8's), and
 * calls this only when it did — so one read settles one hold, once.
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
  // Review C2: an ask waiting for this hold goes out now that its read-back proved it.
  if (hold && effected) await settleHoldingConsult(d, scope.interactionId);
}

/**
 * `B6` A1 / SP-3: a new claim of authority removes the previous generation's
 * legs. Browser polling cannot be relied on — a console on a call stops
 * polling — so the claim itself, as an engine decision, withdraws each live
 * admission of the superseded session, queues termination of that exact leg,
 * and holds the customer exactly as a lost agent would (`onAgentLeft`). The
 * new console then re-attaches through the E6 path.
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

/** One preemptive, convergent termination of a leg whose admission the caller
 * has already withdrawn (the executor refuses to end a still-admitted leg). */
/** Review DQ A1: a termination that is still `pending` past its deadline was
 * never sent (no submission) and never will be, yet it holds the leg against
 * any later command. Retire it so a fresh termination can be dispatched. */
export async function retireExpiredTerminations(d: Decision, legId: string): Promise<void> {
  await d.tx.execute(sql`UPDATE commands SET state = 'failed', failure_reason = 'dispatch_deadline_expired', settled_at = clock_timestamp()
    WHERE desired_effect->>'kind' = 'leg.terminate-obsolete' AND desired_effect->>'legId' = ${legId} AND state = 'pending'
      AND deadline <= clock_timestamp() AND NOT EXISTS (SELECT 1 FROM command_submissions s WHERE s.command_id = commands.id)`);
}
/** `revised`: the leg's expectations a preemptive command of this same decision already took (5e review I1: a lead's
 * end mutes and terminates her leg in one decision — a resource is revised once per decision). */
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
 * Full review m1: a termination decided while dispatch is closed (takeover recovery: up to 30 s an inventory attempt,
 * 10 s between failed ones; or a short lease budget) can lapse unsent — failed on its deadline with no submission, and
 * nothing decided it again. A lead's leg is sent again by `sweepSupervisions`, an external or outbound leg by its own
 * sweep or the provider's limits; a superseded, hold-capped or withdrawn agent's leg was not, so her old device could
 * stay in the caller's room. So an agent leg withdrawn from every admission, still up and not confirmed out of the room
 * (`member.left`, or a read: `agent.left_by_read`), whose every termination has ended and one of them was never sent,
 * is queued for termination again.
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
 * Review F1b (the m1 remainder): a lost agent's hold of the caller (`onAgentLeft`, `supersedeAgentLegs`: a `reattach`
 * span) decided while dispatch is closed — a takeover's inventory, up to 30 s an attempt and 10 s between failed ones —
 * could lapse unsent: its 30 s effect deadline failed the operation and its command with no submission, and nothing
 * decided it again. The caller, re-queued on the max-wait rails, heard silence instead of hold music until an agent
 * answered or max wait took them to voicemail — bounded, but by minutes. The re-attach's unhold could lapse the same
 * way, leaving the caller on hold music with the agent back. So the latest hold or unhold of a live caller still in
 * their open room, on a re-attach span still open, failed with no submission, is decided again: the same intent, once
 * per lapse (`customer.hold_resent`), until it is sent. Not while a voicemail redirect may be taking them out.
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
 * Review EB A1: an agent admission withdrawn before its join was confirmed (a
 * transfer's reclaim, max wait cancelling the group) can still land — its join
 * document was already handed over. Its leg is ended, as `transferCall` ends
 * the sender's: otherwise that agent could sit in the caller's room with no
 * admission and nothing to end her, and her late join's cleanup would run
 * with no termination to find. One termination per leg; an ended leg, or one
 * whose termination is already queued or sent, is left alone.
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
 * `C0` A1: a room is still occupied by an agent whose admission was withdrawn
 * (superseded or hung up) until Twilio confirms that member LEFT. Queuing its
 * termination is not enough: the new device's join fences the room and its
 * own leg, not the old leg, and a failed termination would leave both devices
 * on the call. So no new agent is let in — offered, accepted or joined —
 * while an agent leg that was confirmed in the room has not been confirmed out.
 *
 * Full review m3: "confirmed in" is her join's operation effected too — a join confirmed by a read (the early read,
 * RN-8) writes no `member.joined`. Full review I-2: "confirmed out" is also a read of her participant that found her
 * gone (`agent.left_by_read`, `./agent-legs.ts`), or her call ended — a leave that is lost must not shut the room.
 */
export const departingAgentSql = (mediaSessionIdColumn: unknown) => sql`EXISTS (SELECT 1 FROM legs l
  JOIN admissions a ON a.leg_id = l.id AND a.role = 'agent' AND a.state <> 'admitted'
  WHERE a.media_session_id = ${mediaSessionIdColumn} AND l.state <> 'ended'
    AND ${agentJoinedSql(sql`l.id`, sql`a.operation_id`)}
    AND NOT EXISTS (SELECT 1 FROM observations o WHERE o.leg_id = l.id AND o.type = 'member.left' AND o.applied_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM call_events e WHERE e.interaction_id = a.interaction_id AND e.type = 'agent.left_by_read' AND e.payload->>'legId' = l.id))`;
/** Full review m3: an agent leg confirmed in its room — by her `member.joined`, or her join's operation effected (a read). */
export const agentJoinedSql = (legId: unknown, operationId: unknown) => sql`(EXISTS (SELECT 1 FROM observations o WHERE o.leg_id = ${legId}
    AND o.type = 'member.joined' AND o.applied_at IS NOT NULL)
  OR EXISTS (SELECT 1 FROM operations jo WHERE jo.id = ${operationId} AND jo.state = 'effected'))`;
export async function agentStillDeparting(d: Decision, mediaSessionId: string): Promise<boolean> {
  const [row] = await d.tx.execute<{ busy: boolean }>(sql`SELECT ${departingAgentSql(mediaSessionId)} AS busy`);
  return row.busy === true;
}
