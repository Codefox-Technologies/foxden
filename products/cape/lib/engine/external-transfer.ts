import { and, eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { admissions, legs, resources } from "@/lib/db/schema/engine";
import { commands, operations } from "@/lib/db/schema/executor";
import { transferDestinations } from "@/lib/db/schema/hold-transfer";
import { newId } from "@/lib/ids";
import { driverConfig } from "@/lib/driver/config";
import { countryOf, normaliseDialled } from "@/lib/outbound/number";
import { originOf, priceTerms, ratesFor, terminationRated, unratedIsBounded, type Quote } from "@/lib/outbound/billing";
import { attachCommand, headroom, holdReservations, releaseByProof } from "@/lib/executor/reservations";
import { originationsOf } from "@/lib/outbound/limits";
import { attemptMayBeLiveSql } from "@/lib/outbound/sql";
import type { Decision } from "./decide";
import { queueTermination, retireExpiredTerminations } from "./reattach";

/**
 * The external LEG of an anchored transfer; the transfer's lifecycle is `transfer.ts`'s. The customer stays in our
 * conference and the external party is added to it by one `participant.originate`: sent once, never repeated on an
 * unknown outcome. The only numbers that can be dialled are the admin allowlist's, re-read at the fence, with the
 * number the customer dialled as caller ID. Money is bounded by counts (live legs and originations per client,
 * checked in the decision and again at the fence) and by the reservation ledger, which holds the leg's bounded
 * maximum.
 */
export const EXTERNAL_KIND = "external-anchored";
const EXTERNAL_RING_TIMEOUT_SECONDS = 30;
export const EXTERNAL_CONCURRENT_LEGS_PER_CLIENT = 3;
const EXTERNAL_TRANSFERS_PER_CLIENT_PER_DAY = 50;
const ORIGINATE_EFFECT_SECONDS = 40;
/** No dispatch after the setup timer: an origination not sent by then is no longer wanted. */
const ORIGINATE_DISPATCH_SECONDS = 10;
/** The provider's view of an external leg is trusted to have ended this long after its caps ran out. */
const LIVE_SLACK_SECONDS = 60;

export type Destination = typeof transferDestinations.$inferSelect;

/** Of THIS client, never another client's. */
export async function destinationOf(q: DbOrTx, destinationId: string, clientId: string): Promise<Destination | null> {
  const [row] = await q.select().from(transferDestinations).where(and(eq(transferDestinations.id, destinationId),
    eq(transferDestinations.clientId, clientId), sql`${transferDestinations.archivedAt} IS NULL`));
  return row ?? null;
}

export async function tenantDestinations(q: DbOrTx, tenantId: string) {
  return q.select({ id: transferDestinations.id, label: transferDestinations.label, e164: transferDestinations.e164,
    maxMinutes: transferDestinations.maxMinutes }).from(transferDestinations)
    .where(and(eq(transferDestinations.tenantId, tenantId), sql`${transferDestinations.archivedAt} IS NULL`))
    .orderBy(transferDestinations.label, transferDestinations.id);
}

/** An external party is (or is being added) in this room: the call is theirs, not the queue's. Offer it to no agent. */
export const externalPresentSql = (mediaSessionIdColumn: unknown) => sql`EXISTS (SELECT 1 FROM admissions xa
  WHERE xa.media_session_id = ${mediaSessionIdColumn} AND xa.role = 'external' AND xa.state = 'admitted')`;

/** Including a consult's outside leg, counted once, also after a hand-over made a transfer of the same leg. */
export const liveExternalLegsSql = (clientId: unknown) => sql`(SELECT count(DISTINCT x.leg_id)::int FROM (
    SELECT t.external_leg_id AS leg_id, t.max_seconds FROM transfers t WHERE t.client_id = ${clientId} AND t.external_leg_id IS NOT NULL
    UNION ALL
    SELECT c.target_leg_id, (oc.desired_effect->>'maxSeconds')::int FROM consults c JOIN commands oc ON oc.id = c.originate_command_id
      WHERE c.client_id = ${clientId} AND c.target_kind = 'external') x
  JOIN legs l ON l.id = x.leg_id
  WHERE l.state <> 'ended' AND l.started_at + (x.max_seconds + ${EXTERNAL_RING_TIMEOUT_SECONDS} + ${LIVE_SLACK_SECONDS}) * interval '1 second' > clock_timestamp())`;
/**
 * Outbound customer legs of a client that may still be live. Outbound and external legs share the provider profile's
 * concurrency, so each side's bound counts the other's.
 */
const OUTBOUND_LIVE_SLACK_SECONDS = 10 + 10 + 40 + 60;
export const liveOutboundSql = (clientId: unknown, exceptAttemptId: string | null = null) => sql`(SELECT count(*)::int FROM outbound_attempts a
  LEFT JOIN legs l ON l.id = a.leg_id
  WHERE a.client_id = ${clientId} AND a.id IS DISTINCT FROM ${exceptAttemptId} AND a.ended_at IS NULL AND a.placement <> 'never-executed'
    AND (l.id IS NULL OR l.state <> 'ended') AND ${attemptMayBeLiveSql("a", sql`clock_timestamp()`, OUTBOUND_LIVE_SLACK_SECONDS)})`;
/**
 * External originations of a client in the last 24 h: each transfer's, and each outside consult's: a hand-over's
 * transfer dialled nothing of its own (`consult_id`), so it is the consult that counts.
 */
export const recentExternalSql = (clientId: unknown) => sql`((SELECT count(*)::int FROM transfers t
  WHERE t.client_id = ${clientId} AND t.kind = ${EXTERNAL_KIND} AND t.consult_id IS NULL AND t.initiated_at > clock_timestamp() - interval '24 hours')
  + (SELECT count(*)::int FROM consults c WHERE c.client_id = ${clientId} AND c.target_kind = 'external' AND c.originate_command_id IS NOT NULL
    AND c.initiated_at > clock_timestamp() - interval '24 hours'))`;

const externalExposureSeconds = (maxSeconds: number) => ORIGINATE_DISPATCH_SECONDS + EXTERNAL_RING_TIMEOUT_SECONDS + maxSeconds;
/**
 * The transferee's minutes, the per-leg fee and their conference seat. `from` is its caller ID: from the
 * destination's own country the call is local.
 */
async function externalQuote(tx: Tx, e164: string, maxSeconds: number, from: string): Promise<Quote> {
  const n = normaliseDialled(e164);
  const country = n.ok ? n.country : countryOf(e164);
  const at = { country, kind: n.ok ? n.kind : "unknown" as const, origin: originOf(countryOf(from), country) };
  const s = externalExposureSeconds(maxSeconds);
  return priceTerms([{ charge: "termination", count: 1, seconds: s }, { charge: "platform", count: 1, seconds: s }, { charge: "conference", count: 1, seconds: s }],
    await ratesFor(tx, driverConfig().id, at.country, at.kind, at.origin, { to: n.ok ? n.e164 : e164, from }), at);
}

export type CapacityRefusal = "concurrency" | "daily" | "budget" | "rate_unavailable";

const destinationCountry = (e164: string) => { const n = normaliseDialled(e164); return n.ok ? n.country : countryOf(e164); };

/**
 * The destination country a transfer was refused `rate_unavailable` for, so its rate can be looked up in the
 * background (never inside the transfer's request).
 */
export async function destinationCountryOf(q: DbOrTx, destinationId: string, clientId: string): Promise<string | null> {
  const destination = await destinationOf(q, destinationId, clientId);
  return destination ? destinationCountry(destination.e164) : null;
}
export async function externalCapacity(tx: Tx, clientId: string, destination?: Destination, from?: string): Promise<CapacityRefusal | null> {
  const [row] = await tx.execute<{ live: number; outbound: number; recent: number }>(sql`SELECT ${liveExternalLegsSql(clientId)} AS live,
    ${liveOutboundSql(clientId)} AS outbound, ${recentExternalSql(clientId)} AS recent`);
  // The client's limit (one more than its live calls, never fewer than this file's 3).
  if (row.live + row.outbound >= Math.max(EXTERNAL_CONCURRENT_LEGS_PER_CLIENT, await originationsOf(tx, clientId))) return "concurrency";
  if (row.recent >= EXTERNAL_TRANSFERS_PER_CLIENT_PER_DAY) return "daily";
  if (!destination || !from) return null;
  // Never priced at an unrated bound that is no ceiling on this driver.
  if (!unratedIsBounded(driverConfig().id) && !(await terminationRated(tx, driverConfig().id, destinationCountry(destination.e164)))) return "rate_unavailable";
  const room = await headroom(tx, { subjectClass: "external-transfer", tenantId: destination.tenantId, clientId,
    spend: await externalQuote(tx, destination.e164, destination.maxMinutes * 60, from) });
  return room ? (room.class === "spend" ? "budget" : "concurrency") : null;
}

export { outsideReason, type OutsideRefusalReason } from "./outside-reason";

export async function callerIdOf(tx: Tx, interactionId: string, clientId: string): Promise<string | null> {
  const [row] = await tx.execute<{ e164: string }>(sql`SELECT n.e164 FROM call_events e JOIN numbers n ON n.id = e.payload->>'numberId'
    WHERE e.interaction_id = ${interactionId} AND e.type = 'inbound.plan_committed' AND n.client_id = ${clientId} LIMIT 1`);
  return row?.e164 ?? null;
}

type Scope = { tenantId: string; clientId: string; interactionId: string };

/**
 * The command carries everything the fence re-checks: the destination and the exact number, the caller ID, the
 * transfer, the cap, and the routing generation the admission was made at.
 */
export async function originateExternal(d: Decision, scope: Scope, args: { mediaSessionId: string; routingGeneration: number;
  /** Whose leg it is: a blind transfer's, or an outside consult's: the fence re-reads that row. */
  for: { transferId: string } | { consultId: string }; destination: Destination; from: string; maxSeconds: number }): Promise<{ legId: string; commandId: string; operationId: string }> {
  const { tx } = d;
  const legId = newId("leg"), admissionId = newId("adm"), operationId = newId("opr"), commandId = newId("cmd");
  await tx.insert(legs).values({ id: legId, interactionId: scope.interactionId, tenantId: scope.tenantId, role: "external", state: "pending" });
  await tx.insert(resources).values({ id: legId, kind: "leg", conflictClass: "ordinary" });
  // The conflict set is the new leg alone: an origination left `uncertain` by a lost response must not fence the room,
  // or no agent could join the caller until the reconciler settled it.
  const expectations = await d.revise([{ resourceId: legId, kind: "leg", observedRevision: 0, barrierSeq: 0 }]);
  // The leg and its bounded maximum, held in this decision; `externalCapacity` read the headroom under the same locks,
  // so a refusal here is a defect, never a race.
  const held = await holdReservations(tx, { subjectClass: "external-transfer", subjectRef: legId, tenantId: scope.tenantId, clientId: scope.clientId,
    interactionId: scope.interactionId, attemptId: null, spend: await externalQuote(tx, args.destination.e164, args.maxSeconds, args.from),
    maxSeconds: externalExposureSeconds(args.maxSeconds) });
  if ("refused" in held) throw new Error(`reservation_refused_after_headroom:${held.refused.class}`);
  await tx.insert(operations).values({ id: operationId, ...scope, kind: "originate-external-leg", effectObservation: "member.joined",
    effectDeadline: sql`clock_timestamp() + ${ORIGINATE_EFFECT_SECONDS} * interval '1 second'` });
  await tx.insert(admissions).values({ id: admissionId, mediaSessionId: args.mediaSessionId, interactionId: scope.interactionId, legId, operationId,
    routingGeneration: args.routingGeneration, role: "external", state: "admitted", muteUntilAdmitted: "no", decidedAt: sql`clock_timestamp()` });
  await tx.insert(commands).values({ id: commandId, operationId, ...scope, resourceId: legId,
    affectedResources: expectations.map(r => r.resourceId), resourceExpectations: expectations, fenceClass: "epoch-only",
    leaderEpoch: d.leaderEpoch, decisionSeq: d.seq, decisionOrdinal: d.ordinal(), routingGeneration: args.routingGeneration, agentSessionGeneration: null,
    campaignEpoch: null, claimId: null, reservationRefs: held.refs, attemptId: null, deadlineTokenId: null,
    // Every origination carries a policy reference. There is no policy table yet; the reference is the allowlist row the
    // fence re-reads.
    policyRef: args.destination.id, dependsOn: [],
    deadline: sql`clock_timestamp() + ${ORIGINATE_DISPATCH_SECONDS} * interval '1 second'`,
    desiredEffect: { kind: "participant.originate", legId, mediaSessionId: args.mediaSessionId, admissionId, planRevision: 1,
      ...args.for, destinationId: args.destination.id, to: args.destination.e164, from: args.from,
      ringTimeoutSeconds: EXTERNAL_RING_TIMEOUT_SECONDS, maxSeconds: args.maxSeconds, purpose: "consultId" in args.for ? "external-consult" : "external-transfer" },
    effectClass: "generative-chargeable", conflictClass: "ordinary", priority: "normal", capabilityRefs: [] });
  await attachCommand(tx, legId, commandId);
  return { legId, commandId, operationId };
}

/**
 * Withdraws the admission, stops an origination that has not left us, and ends a leg that may exist. Idempotent. An
 * origination provably never sent marks the leg ended, so it holds no concurrency slot; one that may have executed is
 * terminated.
 */
export async function releaseExternalLeg(d: Decision, scope: Scope, legId: string, reason: string,
  /** An outbound call's customer leg is released by the same rule (its origination is the same command). */
  role: "external" | "customer" = "external"): Promise<{ terminateCommandId: string | null }> {
  const { tx } = d;
  await tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` })
    .where(and(eq(admissions.legId, legId), eq(admissions.role, role), eq(admissions.state, "admitted")));
  const [leg] = await tx.select().from(legs).where(eq(legs.id, legId)).for("update");
  if (!leg || leg.state === "ended") return { terminateCommandId: null };
  const [originate] = await tx.select().from(commands).where(and(eq(commands.interactionId, scope.interactionId),
    sql`${commands.desiredEffect}->>'kind' = 'participant.originate'`, sql`${commands.desiredEffect}->>'legId' = ${legId}`)).for("update");
  if (originate) await tx.update(operations).set({ state: "failed", failureReason: reason, settledAt: sql`clock_timestamp()` })
    .where(and(eq(operations.id, originate.operationId), inArray(operations.state, ["planned", "in_flight"])));
  const unsent = !originate || originate.state === "cancelled" || (originate.state === "pending" || originate.state === "failed") &&
    (await tx.execute(sql`SELECT 1 FROM command_submissions WHERE command_id = ${originate.id} LIMIT 1`)).length === 0;
  if (unsent) {
    if (originate?.state === "pending") await tx.update(commands).set({ state: "cancelled", failureReason: reason, settledAt: sql`clock_timestamp()` })
      .where(and(eq(commands.id, originate.id), eq(commands.state, "pending")));
    await tx.update(legs).set({ state: "ended", endCause: "not-originated" }).where(eq(legs.id, legId));
    // Never sent: the leg's reservations go back on that proof.
    if (originate) await releaseByProof(tx, { commandId: originate.id }, reason);
    return { terminateCommandId: null };
  }
  // A provider rejection proves that no call exists.
  const rejected = originate.state === "failed" && (await tx.execute(sql`SELECT 1 FROM command_submissions WHERE command_id = ${originate.id}
    AND knowledge_state = 'never-executed'`)).length > 0;
  if (rejected) {
    await tx.update(legs).set({ state: "ended", endCause: "not-originated" }).where(eq(legs.id, legId));
    await releaseByProof(tx, { commandId: originate.id }, reason);
    return { terminateCommandId: null };
  }
  const pending = await tx.select({ id: commands.id }).from(commands).where(and(eq(commands.interactionId, scope.interactionId),
    sql`${commands.desiredEffect}->>'kind' = 'leg.terminate-obsolete'`, sql`${commands.desiredEffect}->>'legId' = ${legId}`,
    inArray(commands.state, ["pending", "submitted"]),
    // An expired termination will never be sent; queue a fresh one (a duplicate end is harmless).
    sql`${commands.deadline} > clock_timestamp()`)).limit(1);
  if (pending.length) return { terminateCommandId: pending[0].id };
  await retireExpiredTerminations(d, legId);
  const { commandId } = await queueTermination(d, scope, legId);
  return { terminateCommandId: commandId };
}

export async function endExternalLegs(d: Decision, scope: Scope): Promise<void> {
  const rows = await d.tx.select({ id: legs.id }).from(legs).where(and(eq(legs.interactionId, scope.interactionId), eq(legs.role, "external"),
    sql`${legs.state} <> 'ended'`));
  for (const row of rows) {
    const { terminateCommandId } = await releaseExternalLeg(d, scope, row.id, "call-ended");
    if (terminateCommandId) await d.event("transfer.external_leg_ended_with_call", { legId: row.id, terminateCommandId }, scope);
  }
}
