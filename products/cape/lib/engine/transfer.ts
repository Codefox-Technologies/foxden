import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db, type DbOrTx } from "@/lib/db/client";
import { admissions, interactions, legs } from "@/lib/db/schema/engine";
import { queueVisits } from "@/lib/db/schema/never-stranded";
import { transfers } from "@/lib/db/schema/hold-transfer";
import { commands } from "@/lib/db/schema/executor";
import { newId } from "@/lib/ids";
import { decide, type Decision } from "./decide";
import { currentSession, holdDecided, liveCustomer, myAdmission } from "./hold";
import type { EngineLease } from "./lease";
import { tickItem } from "./tick-item";
import { ensureDefaultQueue, queueOfClient } from "./queues";
import { holdCommand, onAgentJoined, queueTermination, roomEnding, terminateWithdrawnAgentLegs } from "./reattach";
import { currentMaxWait, openQueueVisit, STAFFED_HEARTBEAT_SECONDS, wrapupSecondsSql } from "./voicemail";
import { callerIdOf, destinationCountryOf, destinationOf, EXTERNAL_KIND, externalCapacity, originateExternal, releaseExternalLeg } from "./external-transfer";
import { warmTerminationRate } from "@/lib/outbound/rate-warm";
import { driverConfig } from "@/lib/driver/config";
import { ringingOutbound } from "./outbound";
import { outsideReason, type OutsideRefusalReason } from "./outside-reason";
import { noWrapUpSql } from "@/lib/outbound/sql";
import { countMiss, declineAssignment } from "./assign";
import { consultOnlyLegSql, consultOpen, consultTargetBusySql, declineConsult, onOutsideConsultGone, onOutsideConsultJoined, onOutsideConsultRinging } from "./consult";
import { recheckSupervisions } from "./supervise";

/**
 * Blind transfer to an agent, a queue or an external number. In one decision the sender's admission is withdrawn, the
 * caller is held and the target offered; the sender gets a return reservation and takes no other work. `setup` runs
 * to the alerting point, `alerting` from there to the accept, the same timer as the direct offer's timeout. On
 * failure the caller goes back to the sender, bounded by its own timers, or else to a NEW visit on the originating
 * queue with its age kept. To an external number, the join is the answer. After it connected, the outside party
 * leaving rescues the caller; the customer leaving ends the external leg. Setup plus alerting is also the ring
 * timeout the carrier is sent for an outside number (`EXTERNAL_RING_TIMEOUT_SECONDS`), so changing them changes a
 * provider-facing timeout.
 */
export const TRANSFER_SETUP_SECONDS = 10;
const TRANSFER_ALERTING_SECONDS = 20;
const TRANSFER_CONNECT_SECONDS = 10;
const RETURN_RESERVATION_SECONDS = 40;
/** A return is auto-accepted by the originator's console; this bounds a console that never does. */
const RETURN_DELIVERY_SECONDS = 10;
/** An ordinary offer the agent declined is not offered to them again for this long. */
export const DECLINE_EXCLUSION_SECONDS = 60;
export const TRANSFER_NOTE_MAX = 280;

export type TransferTarget = { kind: "agent"; userId: string } | { kind: "queue"; queueId: string } | { kind: "external"; destinationId: string };
export type TransferResult = { status: "accepted"; transferId: string }
  | { status: "refused"; reason: "stale_session" | "not_your_call" | "call_ended" | "not_connected" | "consult_open" | OutsideRefusalReason };
export type DeclineResult = { status: "ok" } | { status: "refused"; reason: "stale_session" };
type Transfer = typeof transfers.$inferSelect;
type Scope = { tenantId: string; clientId: string; interactionId: string };
type FailureCause = "setup" | "no-answer" | "refused" | "connect";

export type AgentState = "available" | "busy" | "away" | "offline";
/**
 * Busy is decided before liveness, because a console on a call stops polling. Busy: on a live call, connecting, the
 * target of an open transfer or assignment, holding a return reservation, or in wrap-up. Offline: no active session,
 * or no recent poll.
 */
export function agentBusySql(userColumn: unknown) {
  const wrapup = wrapupSecondsSql(sql`s.tenant_id`);
  return sql`(EXISTS (SELECT 1 FROM admissions a JOIN legs l ON l.id = a.leg_id JOIN agent_sessions s ON s.id = l.agent_session_id
        JOIN interactions i ON i.id = a.interaction_id
      WHERE s.user_id = ${userColumn} AND a.role = 'agent' AND a.state = 'admitted' AND i.state = 'live')
    OR EXISTS (SELECT 1 FROM join_tokens j JOIN agent_sessions s ON s.id = j.agent_session_id
      WHERE s.user_id = ${userColumn} AND s.state = 'active' AND j.used_at IS NULL AND j.expires_at > clock_timestamp())
    OR EXISTS (SELECT 1 FROM transfers t WHERE t.target_user_id = ${userColumn} AND t.state IN ('offered', 'accepted'))
    OR EXISTS (SELECT 1 FROM offer_assignments oa WHERE oa.target_user_id = ${userColumn} AND oa.state = 'offered')
    OR ${consultTargetBusySql(userColumn)}
    OR ${reservedSql(userColumn)}
    OR EXISTS (SELECT 1 FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id JOIN interactions i ON i.id = l.interaction_id
      WHERE s.user_id = ${userColumn} AND l.role = 'agent' AND NOT ${noWrapUpSql(sql`l.interaction_id`)} AND NOT ${consultOnlyLegSql(sql`l.id`)}
        AND (i.closed_at > clock_timestamp() - ${wrapup} * interval '1 second'
          OR EXISTS (SELECT 1 FROM transfers t WHERE t.from_leg_id = l.id AND t.initiated_at > clock_timestamp() - ${wrapup} * interval '1 second')
          -- Stage 5c: a leg a consult let go while the call goes on (handed over, left, sent back) is in wrap-up too.
          OR EXISTS (SELECT 1 FROM call_events ce WHERE ce.interaction_id = l.interaction_id AND ce.type = 'consult.agent_released'
            AND ce.payload->>'legId' = l.id AND ce.payload->>'wrapUp' = 'true' AND ce.recorded_at > clock_timestamp() - ${wrapup} * interval '1 second'))
        AND NOT EXISTS (SELECT 1 FROM call_events e JOIN agent_sessions ws ON ws.id = e.payload->>'agentSessionId'
          WHERE e.interaction_id = l.interaction_id AND e.type IN ('wrapup.recorded', 'wrapup.skipped') AND ws.user_id = ${userColumn} AND e.recorded_at >= l.started_at)))`;
}
export function agentStateSql(userColumn: unknown) {
  const busy = agentBusySql(userColumn);
  return sql<AgentState>`CASE
    WHEN NOT EXISTS (SELECT 1 FROM agent_sessions s WHERE s.user_id = ${userColumn} AND s.state = 'active') THEN 'offline'
    WHEN ${busy} THEN 'busy'
    WHEN EXISTS (SELECT 1 FROM agent_sessions s WHERE s.user_id = ${userColumn} AND s.state = 'active' AND s.away_since IS NOT NULL) THEN 'away'
    WHEN NOT EXISTS (SELECT 1 FROM agent_sessions s WHERE s.user_id = ${userColumn} AND s.state = 'active'
      AND s.last_heartbeat_at > clock_timestamp() - ${STAFFED_HEARTBEAT_SECONDS} * interval '1 second') THEN 'offline'
    ELSE 'available' END`;
}
export function reservedSql(userColumn: unknown, exceptInteraction?: unknown) {
  const except = exceptInteraction ? sql`AND t.interaction_id <> ${exceptInteraction}` : sql``;
  return sql`EXISTS (SELECT 1 FROM transfers t WHERE t.from_user_id = ${userColumn} AND t.kind IN ('agent', ${EXTERNAL_KIND}) ${except}
    AND ((t.state IN ('offered', 'accepted') AND t.reservation_until > clock_timestamp()) OR t.return_state IN ('offered', 'accepted')))`;
}

export async function transferTargets(q: DbOrTx, tenantId: string, exceptUserId: string) {
  return q.execute<{ userId: string; name: string; state: AgentState }>(sql`SELECT u.id AS "userId", u.name, ${agentStateSql(sql`u.id`)} AS state
    FROM users u WHERE u.id <> ${exceptUserId} AND EXISTS (SELECT 1 FROM agent_sessions s WHERE s.user_id = u.id AND s.tenant_id = ${tenantId})
    ORDER BY u.name, u.id LIMIT 200`);
}

async function openTransfer(d: Decision, interactionId: string): Promise<Transfer | undefined> {
  const [t] = await d.tx.select().from(transfers).where(and(eq(transfers.interactionId, interactionId),
    or(inArray(transfers.state, ["offered", "accepted"]), inArray(transfers.returnState, ["offered", "accepted"])))).for("update");
  return t;
}
async function clock(d: Decision): Promise<Date> {
  const [row] = await d.tx.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
  return new Date(row.at);
}
const seconds = (from: Date | null, to: Date | null) => from && to ? Math.round((to.getTime() - from.getTime()) / 100) / 10 : null;

export async function transferCall(owner: EngineLease, args: { userId: string; agentSessionId: string; generation: number; interactionId: string;
  target: TransferTarget; note: string | null }): Promise<TransferResult> {
  const result = await transferDecision(owner, args);
  // An outside number with no rate is refused at once; its rate is looked up in the background (never in this request),
  // so the next try finds it.
  if (result.status === "refused" && result.reason === "rate_unavailable" && args.target.kind === "external") {
    const [call] = await db.select({ clientId: interactions.clientId }).from(interactions).where(eq(interactions.id, args.interactionId));
    if (call) void destinationCountryOf(db, args.target.destinationId, call.clientId).then(country => warmTerminationRate(driverConfig().id, country), () => {});
  }
  return result;
}

async function transferDecision(owner: EngineLease, args: Parameters<typeof transferCall>[1]): Promise<TransferResult> {
  return decide(owner, async d => {
    const { tx } = d;
    const session = await currentSession(d, args);
    if (!session) return { status: "refused", reason: "stale_session" } as const;
    const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, args.interactionId)).for("update");
    if (!interaction || interaction.tenantId !== session.tenantId) return { status: "refused", reason: "not_your_call" } as const;
    if (interaction.state !== "live") return { status: "refused", reason: "call_ended" } as const;
    // An outbound call still ringing has nobody to hand on yet.
    if (await ringingOutbound(d, interaction.id)) return { status: "refused", reason: "not_connected" } as const;
    // No blind transfer while a consult (or three-way) is open: Hand over, Back to caller or Leave first.
    if (await consultOpen(d, interaction.id)) return { status: "refused", reason: "consult_open" } as const;
    const customer = await liveCustomer(d, interaction.id);
    if (!customer) return { status: "refused", reason: "call_ended" } as const;
    const mine = await myAdmission(d, interaction.id, session.id, interaction.routingGeneration);
    if (!mine || await openTransfer(d, interaction.id)) return { status: "refused", reason: "not_your_call" } as const;
    const note = args.note?.trim().slice(0, TRANSFER_NOTE_MAX) || null;
    let queueId: string | null = null;
    let external: { destination: NonNullable<Awaited<ReturnType<typeof destinationOf>>>; from: string } | null = null;
    if (args.target.kind === "agent") {
      if (args.target.userId === session.userId) return { status: "refused", reason: "target_unavailable" } as const;
      // Never H1–H7: a target who is busy, in wrap-up or offline refuses.
      const [row] = await tx.execute<{ state: AgentState; member: boolean }>(sql`SELECT ${agentStateSql(args.target.userId)} AS state,
        EXISTS (SELECT 1 FROM agent_sessions s WHERE s.user_id = ${args.target.userId} AND s.tenant_id = ${session.tenantId}) AS member`);
      if (!row.member || row.state !== "available") return { status: "refused", reason: "target_unavailable" } as const;
    } else if (args.target.kind === "queue") {
      // A queue of another client is refused, never "disabled".
      const queue = await queueOfClient(tx, args.target.queueId, interaction.clientId);
      if (!queue) return { status: "refused", reason: "target_unavailable" } as const;
      queueId = queue.id;
    } else {
      // Only this client's allowlist, never a typed number; the caller ID is the number the customer dialled.
      const destination = await destinationOf(tx, args.target.destinationId, interaction.clientId);
      const from = destination ? await callerIdOf(tx, interaction.id, interaction.clientId) : null;
      const capacity = destination && from ? await externalCapacity(tx, interaction.clientId, destination, from) : null;
      if (!destination || !from || capacity) {
        await d.event("transfer.external_refused", { destinationId: args.target.destinationId, reason: !destination ? "destination" : !from ? "caller-id" : capacity,
          agentSessionId: session.id }, { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id });
        return { status: "refused", reason: outsideReason(!destination ? "destination" : !from ? "caller-id" : capacity!) } as const;
      }
      external = { destination, from };
    }
    const scope: Scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
    const routingGeneration = interaction.routingGeneration + 1;
    await tx.update(interactions).set({ routingGeneration }).where(eq(interactions.id, interaction.id));
    // The originator's talk ends in this decision. The admission goes first, so the leg's own `member.left` takes no
    // re-attach path.
    await tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` }).where(eq(admissions.id, mine.admission.id));
    const termination = await queueTermination(d, scope, mine.leg.id);
    // Waiting treatment: the caller alone in a started room hears silence.
    const hold = await holdDecided(d, interaction.id) ? null : await holdCommand(d, scope, customer.leg.id, customer.room.id, true, null, "transfer");
    const [origin] = await tx.select().from(queueVisits).where(eq(queueVisits.interactionId, interaction.id))
      .orderBy(desc(queueVisits.createdAt), desc(queueVisits.enteredAt)).limit(1);
    const at = await clock(d), id = newId("trf");
    const toAgent = args.target.kind === "agent";
    const offered = toAgent || !!external;
    const kind = external ? EXTERNAL_KIND : args.target.kind;
    const maxSeconds = external ? external.destination.maxMinutes * 60 : null;
    const leg = external ? await originateExternal(d, scope, { mediaSessionId: customer.room.id, routingGeneration, for: { transferId: id },
      destination: external.destination, from: external.from, maxSeconds: maxSeconds! }) : null;
    await tx.insert(transfers).values({ id, ...scope, kind, fromUserId: session.userId, fromAgentSessionId: session.id,
      fromLegId: mine.leg.id, targetUserId: toAgent ? (args.target as { userId: string }).userId : null, targetQueueId: queueId,
      originVisitId: origin?.id ?? null, note, state: offered ? "offered" : "completed", routingGeneration, initiatedAt: at,
      reservationUntil: offered ? new Date(at.getTime() + RETURN_RESERVATION_SECONDS * 1000) : null, resolvedAt: offered ? null : at,
      destinationId: external?.destination.id ?? null, externalLegId: leg?.legId ?? null, originateCommandId: leg?.commandId ?? null, maxSeconds });
    await d.event("transfer.initiated", { transferId: id, kind, targetUserId: toAgent ? (args.target as { userId: string }).userId : null,
      targetQueueId: queueId, note, fromAgentSessionId: session.id, fromLegId: mine.leg.id, terminateCommandId: termination.commandId,
      holdCommandId: hold?.commandId ?? null, ...(offered ? { setupTimeoutSeconds: TRANSFER_SETUP_SECONDS, alertingTimeoutSeconds: TRANSFER_ALERTING_SECONDS,
        returnReservationSeconds: RETURN_RESERVATION_SECONDS } : {}),
      ...(external ? { destinationId: external.destination.id, destinationLabel: external.destination.label, externalLegId: leg!.legId,
        originateCommandId: leg!.commandId, maxSeconds } : {}) },
      { ...scope, routingGeneration, agentSessionGeneration: session.generation });
    if (!offered) {
      const visitId = await openQueueVisit(d, scope, at, currentMaxWait(), { queueId: queueId!, cause: "transfer", transferId: id });
      await d.event("transfer.completed", { transferId: id, kind: "queue", queueId, visitId }, { ...scope, routingGeneration });
    }
    // The scope recheck in this decision: the sender's leg is gone, so a whisper to her drops to listen; an
    // external-anchored transfer ends monitoring.
    await recheckSupervisions(d, interaction.id, "transfer.initiated", { external: !!external });
    return { status: "accepted", transferId: id } as const;
  });
}

/**
 * May THIS user take this call now, given any transfer on it? Records the target's accept, which stops the alerting
 * timer, or the originator's taking of the return. A user who holds a return reservation is refused any other offer.
 */
export async function transferAdmitsAccept(d: Decision, interactionId: string, userId: string, agentSessionId: string): Promise<boolean> {
  const { tx } = d;
  const t = await openTransfer(d, interactionId);
  if (!t) {
    const [row] = await tx.execute<{ reserved: boolean }>(sql`SELECT ${reservedSql(userId, interactionId)} AS reserved`);
    return row.reserved !== true;
  }
  const scope = { tenantId: t.tenantId, clientId: t.clientId, interactionId };
  if (t.state === "offered" || t.state === "accepted") {
    if (t.targetUserId !== userId) return false;
    if (t.state === "accepted") return true; // A re-accept inside the connect window: the timer is not reset.
    const [live] = await tx.execute<{ ok: boolean }>(sql`SELECT (CASE WHEN alerted_at IS NULL
      THEN initiated_at + ${TRANSFER_SETUP_SECONDS} * interval '1 second' > clock_timestamp()
      ELSE alerted_at + ${TRANSFER_ALERTING_SECONDS} * interval '1 second' > clock_timestamp() END) AS ok FROM transfers WHERE id = ${t.id}`);
    if (live?.ok !== true) return false; // The sweep fails it on its own timer.
    const at = await clock(d);
    const [row] = await tx.update(transfers).set({ state: "accepted", acceptedAt: at, acceptedSessionId: agentSessionId, alertedAt: t.alertedAt ?? at })
      .where(eq(transfers.id, t.id)).returning();
    await d.event("transfer.accepted", { transferId: t.id, agentSessionId, setupSeconds: seconds(row.initiatedAt, row.alertedAt),
      alertingSeconds: seconds(row.alertedAt, at), alertingPointBy: t.alertedAt ? "offer-delivered" : "accept" }, { ...scope, routingGeneration: t.routingGeneration });
    return true;
  }
  if (t.fromUserId !== userId) return false;
  if (t.returnState === "offered") {
    await tx.update(transfers).set({ returnState: "accepted", returnAcceptedAt: sql`clock_timestamp()` }).where(eq(transfers.id, t.id));
    await d.event("transfer.return_accepted", { transferId: t.id, agentSessionId }, scope);
  }
  return true;
}

export async function transferAdmitsJoin(d: Decision, interactionId: string, userId: string): Promise<boolean> {
  const t = await openTransfer(d, interactionId);
  if (!t) return true;
  if (t.state === "accepted") return t.targetUserId === userId;
  if (t.state === "offered") return false;
  return t.returnState === "accepted" && t.fromUserId === userId;
}

export async function onTransferJoined(d: Decision, interactionId: string, agentUserId: string | null, causedByObservationId: string | null): Promise<void> {
  const t = await openTransfer(d, interactionId);
  if (!t || !agentUserId) return;
  const scope = { tenantId: t.tenantId, clientId: t.clientId, interactionId, causedByObservationId };
  const at = await clock(d);
  if (t.state === "accepted" && t.targetUserId === agentUserId) {
    await d.tx.update(transfers).set({ state: "completed", resolvedAt: at }).where(eq(transfers.id, t.id));
    await d.event("transfer.completed", { transferId: t.id, kind: "agent", targetUserId: agentUserId, setupSeconds: seconds(t.initiatedAt, t.alertedAt),
      alertingSeconds: seconds(t.alertedAt, t.acceptedAt), connectSeconds: seconds(t.acceptedAt, at) }, scope);
    await recheckSupervisions(d, interactionId, "transfer.completed");
  } else if (t.returnState === "accepted" && t.fromUserId === agentUserId) {
    await d.tx.update(transfers).set({ returnState: "connected", returnResolvedAt: at }).where(eq(transfers.id, t.id));
    await d.event("transfer.returned", { transferId: t.id, cause: t.failureCause, returnTarget: "originator" }, scope);
  }
}

/**
 * The originator's session is authoritative and healthy, they are on no other call and no one else's target, and the
 * reservation still holds or they are idle and polling.
 */
async function originatorEligible(d: Decision, t: Transfer): Promise<boolean> {
  const [row] = await d.tx.execute<{ ok: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM agent_sessions s WHERE s.user_id = ${t.fromUserId} AND s.state = 'active'
      AND (s.id = ${t.fromAgentSessionId} OR s.last_heartbeat_at > clock_timestamp() - ${STAFFED_HEARTBEAT_SECONDS} * interval '1 second')
      AND (${t.reservationUntil?.toISOString() ?? null}::timestamptz > clock_timestamp()
        OR s.last_heartbeat_at > clock_timestamp() - ${STAFFED_HEARTBEAT_SECONDS} * interval '1 second'))
    AND NOT EXISTS (SELECT 1 FROM admissions a JOIN legs l ON l.id = a.leg_id JOIN agent_sessions s ON s.id = l.agent_session_id
      JOIN interactions i ON i.id = a.interaction_id
      WHERE s.user_id = ${t.fromUserId} AND a.role = 'agent' AND a.state = 'admitted' AND i.state = 'live' AND i.id <> ${t.interactionId})
    AND NOT EXISTS (SELECT 1 FROM transfers o WHERE o.target_user_id = ${t.fromUserId} AND o.state IN ('offered', 'accepted')) AS ok`);
  return row.ok === true;
}

/**
 * Ownership moves: any admitted-but-unconfirmed agent is withdrawn, so a late join takes the obsolete-leg path, and
 * their leg is ended.
 */
async function reclaim(d: Decision, interactionId: string): Promise<number> {
  const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, interactionId)).for("update");
  const routingGeneration = interaction.routingGeneration + 1;
  await d.tx.update(interactions).set({ routingGeneration }).where(eq(interactions.id, interactionId));
  const withdrawn = await d.tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` })
    .where(and(eq(admissions.interactionId, interactionId), eq(admissions.role, "agent"), eq(admissions.state, "admitted")))
    .returning({ id: admissions.id });
  await terminateWithdrawnAgentLegs(d, { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId }, withdrawn.map(w => w.id));
  return routingGeneration;
}

async function openReturnVisit(d: Decision, t: Transfer, scope: Scope, at: Date): Promise<string> {
  const [origin] = t.originVisitId ? await d.tx.select().from(queueVisits).where(eq(queueVisits.id, t.originVisitId)) : [];
  const [interaction] = await d.tx.select({ startedAt: interactions.startedAt }).from(interactions).where(eq(interactions.id, t.interactionId));
  const queueId = origin?.queueId ?? await ensureDefaultQueue(d.tx, scope.tenantId, scope.clientId);
  const orderingAt = origin ? (origin.orderingAt ?? origin.enteredAt) : interaction.startedAt;
  return openQueueVisit(d, scope, at, currentMaxWait(), { queueId, cause: "transfer-return", orderingAt, transferId: t.id });
}

async function failTransfer(d: Decision, t: Transfer, cause: FailureCause, detail: Record<string, unknown> = {}): Promise<void> {
  const scope = { tenantId: t.tenantId, clientId: t.clientId, interactionId: t.interactionId };
  const routingGeneration = await reclaim(d, t.interactionId);
  const released = t.externalLegId ? await releaseExternalLeg(d, scope, t.externalLegId, `transfer-failed:${cause}`) : null;
  const at = await clock(d);
  const eligible = await originatorEligible(d, t);
  await d.tx.update(transfers).set({ state: "failed", failureCause: cause, resolvedAt: at, returnTarget: eligible ? "originator" : "queue",
    returnState: eligible ? "offered" : null, returnOfferedAt: eligible ? at : null }).where(eq(transfers.id, t.id));
  // Never from `initiated`.
  const alertingEnd = t.acceptedAt ?? at;
  await d.event("transfer.failed", { transferId: t.id, kind: t.kind, cause, returnTarget: eligible ? "originator" : "queue",
    setupSeconds: seconds(t.initiatedAt, t.alertedAt ?? at), alertingSeconds: t.alertedAt ? seconds(t.alertedAt, alertingEnd) : null,
    ...(cause === "connect" ? { connectSeconds: seconds(t.acceptedAt, at) } : {}), targetUserId: t.targetUserId,
    ...(t.destinationId ? { destinationId: t.destinationId, externalLegId: t.externalLegId, terminateCommandId: released?.terminateCommandId ?? null } : {}),
    ...detail }, { ...scope, routingGeneration });
  if (!eligible) {
    const visitId = await openReturnVisit(d, t, scope, at);
    await d.tx.update(transfers).set({ returnVisitId: visitId }).where(eq(transfers.id, t.id));
  }
  // A direct transfer that reached the target's console and ran out unanswered is the target's miss. A refusal, a
  // failed connect or one that never reached them is not.
  if (t.kind === "agent" && cause === "no-answer" && t.alertedAt && t.targetUserId) {
    const [target] = await d.tx.execute<{ id: string }>(sql`SELECT id FROM agent_sessions WHERE user_id = ${t.targetUserId} AND state = 'active'`);
    if (target) await countMiss(d, target.id, { interactionId: t.interactionId, transferId: t.id });
  }
  await recheckSupervisions(d, t.interactionId, "transfer.failed");
}

async function failReturn(d: Decision, t: Transfer, cause: "no-answer" | "refused" | "connect"): Promise<void> {
  const scope = { tenantId: t.tenantId, clientId: t.clientId, interactionId: t.interactionId };
  const routingGeneration = await reclaim(d, t.interactionId);
  const at = await clock(d);
  const visitId = await openReturnVisit(d, t, scope, at);
  await d.tx.update(transfers).set({ returnState: "failed", returnFailureCause: cause, returnResolvedAt: at, returnVisitId: visitId }).where(eq(transfers.id, t.id));
  await d.event("transfer.return_failed", { transferId: t.id, cause, next: "queue", visitId }, { ...scope, routingGeneration });
}

/** The contact ended (`onInteractionClosed`): an open transfer or return is cancelled, not failed. */
export async function cancelTransfers(d: Decision, scope: Scope): Promise<void> {
  const t = await openTransfer(d, scope.interactionId);
  if (!t) return;
  const target = t.state === "offered" || t.state === "accepted";
  // An external leg still ringing ends with the call (`endExternalLegs` also runs on close).
  if (target && t.externalLegId) await releaseExternalLeg(d, scope, t.externalLegId, "call-ended");
  await d.tx.update(transfers).set(target ? { state: "cancelled", resolvedAt: sql`clock_timestamp()` }
    : { returnState: "cancelled", returnResolvedAt: sql`clock_timestamp()` }).where(eq(transfers.id, t.id));
  await d.event("transfer.cancelled", { transferId: t.id, reason: "call-ended", phase: target ? "target" : "return" }, scope);
}

export async function sweepTransfers(owner: EngineLease): Promise<void> {
  const due = await db.execute<{ id: string }>(sql`SELECT t.id FROM transfers t JOIN interactions i ON i.id = t.interaction_id
    WHERE (t.state IN ('offered', 'accepted') OR t.return_state IN ('offered', 'accepted')) AND ${dueSql}
    ORDER BY t.initiated_at LIMIT 50`);
  for (const row of due) await tickItem(owner, "transfer", row.id, () => decide(owner, d => resolveDue(d, row.id)));
  // An outside party's leave the room said nothing about, its grace run out: decided again.
  const deferred = await db.execute<{ id: string }>(sql`SELECT t.id FROM transfers t JOIN interactions i ON i.id = t.interaction_id WHERE ${deferredRescueSql}
    ORDER BY t.external_ended_at LIMIT 50`);
  for (const row of deferred) await tickItem(owner, "transfer-rescue", row.id, () => decide(owner, d => resolveDeferredRescue(d, row.id)));
  const capped = await db.execute<{ id: string }>(sql`SELECT t.id FROM transfers t WHERE ${cappedSql} ORDER BY t.accepted_at LIMIT 50`);
  for (const row of capped) await tickItem(owner, "transfer-cap", row.id, () => decide(owner, d => capExternal(d, row.id)));
}
const cappedSql = sql`(t.kind = ${EXTERNAL_KIND} AND t.state = 'completed' AND t.external_ended_at IS NULL AND t.capped_at IS NULL
  AND t.accepted_at + t.max_seconds * interval '1 second' <= clock_timestamp())`;
const dueSql = sql`(i.state <> 'live'
  OR (t.state = 'offered' AND ((t.alerted_at IS NULL AND t.initiated_at + ${TRANSFER_SETUP_SECONDS} * interval '1 second' <= clock_timestamp())
    OR t.alerted_at + ${TRANSFER_ALERTING_SECONDS} * interval '1 second' <= clock_timestamp()
    OR (t.kind = 'agent' AND NOT EXISTS (SELECT 1 FROM agent_sessions s WHERE s.user_id = t.target_user_id AND s.state = 'active'))
    -- 0018: an origination the fence or the provider refused never rings.
    OR EXISTS (SELECT 1 FROM commands c WHERE c.id = t.originate_command_id AND c.state = 'failed')))
  OR (t.state = 'accepted' AND t.accepted_at + ${TRANSFER_CONNECT_SECONDS} * interval '1 second' <= clock_timestamp())
  OR (t.return_state = 'offered' AND (t.return_offered_at + ${RETURN_DELIVERY_SECONDS} * interval '1 second' <= clock_timestamp()
    OR NOT EXISTS (SELECT 1 FROM agent_sessions s WHERE s.user_id = t.from_user_id AND s.state = 'active')))
  OR (t.return_state = 'accepted' AND t.return_accepted_at + ${TRANSFER_CONNECT_SECONDS} * interval '1 second' <= clock_timestamp()))`;

async function resolveDue(d: Decision, transferId: string): Promise<void> {
  const [t] = await d.tx.select().from(transfers).where(eq(transfers.id, transferId)).for("update");
  if (!t) return;
  const [i] = await d.tx.select({ state: interactions.state }).from(interactions).where(eq(interactions.id, t.interactionId)).for("update");
  // Re-read under the lock: an accept or a join may have landed since the scan.
  const [still] = await d.tx.execute<{ due: boolean; target_gone: boolean }>(sql`SELECT ${dueSql} AS due,
    NOT EXISTS (SELECT 1 FROM agent_sessions s WHERE s.user_id = t.target_user_id AND s.state = 'active') AS target_gone
    FROM transfers t JOIN interactions i ON i.id = t.interaction_id WHERE t.id = ${transferId}`);
  if (!still?.due) return;
  const scope = { tenantId: t.tenantId, clientId: t.clientId, interactionId: t.interactionId };
  if (i?.state !== "live") return cancelTransfers(d, scope);
  if (t.state === "offered" && t.originateCommandId) {
    const [originate] = await d.tx.select({ state: commands.state, failureReason: commands.failureReason }).from(commands).where(eq(commands.id, t.originateCommandId));
    if (originate?.state === "failed") return failTransfer(d, t, "setup", { originateRefused: originate.failureReason });
  }
  if (t.state === "offered") return failTransfer(d, t, t.alertedAt ? "no-answer" : "setup");
  if (t.state === "accepted") return failTransfer(d, t, "connect");
  if (t.returnState === "offered") return failReturn(d, t, "no-answer");
  if (t.returnState === "accepted") return failReturn(d, t, "connect");
  void still.target_gone;
}

async function transferOfExternalLeg(d: Decision, legId: string): Promise<Transfer | undefined> {
  const [t] = await d.tx.select().from(transfers).where(eq(transfers.externalLegId, legId)).for("update");
  return t;
}
const scopeOf = (t: Transfer) => ({ tenantId: t.tenantId, clientId: t.clientId, interactionId: t.interactionId });

export async function onExternalRinging(d: Decision, legId: string, causedByObservationId: string): Promise<void> {
  const t = await transferOfExternalLeg(d, legId);
  await d.tx.update(legs).set({ state: "ringing" }).where(and(eq(legs.id, legId), eq(legs.state, "pending")));
  // A leg no transfer owns is an outside consult's.
  if (!t) return onOutsideConsultRinging(d, legId, causedByObservationId);
  if (t.state !== "offered" || t.alertedAt) return;
  // Never after the setup timer ran out: the sweep owns that failure.
  const [row] = await d.tx.execute<{ at: Date; ok: boolean }>(sql`SELECT clock_timestamp() AS at,
    ${t.initiatedAt.toISOString()}::timestamptz + ${TRANSFER_SETUP_SECONDS} * interval '1 second' > clock_timestamp() AS ok`);
  if (!row.ok) return;
  const at = new Date(row.at);
  await d.tx.update(transfers).set({ alertedAt: at }).where(eq(transfers.id, t.id));
  await d.event("transfer.alerting", { transferId: t.id, kind: t.kind, externalLegId: legId, setupSeconds: seconds(t.initiatedAt, at),
    alertingPointBy: "external-ringing" }, { ...scopeOf(t), causedByObservationId });
}

export async function onExternalJoined(d: Decision, legId: string, mediaSessionId: string, causedByObservationId: string | null): Promise<void> {
  const t = await transferOfExternalLeg(d, legId);
  await d.tx.update(legs).set({ state: "answered", answeredAt: sql`clock_timestamp()` }).where(and(eq(legs.id, legId), sql`${legs.state} IN ('pending', 'ringing')`));
  if (!t) return onOutsideConsultJoined(d, legId, causedByObservationId);
  if (t.state !== "offered") return;
  const at = await clock(d);
  const alertedAt = t.alertedAt ?? at;
  await d.tx.update(transfers).set({ state: "completed", acceptedAt: at, alertedAt, resolvedAt: at }).where(eq(transfers.id, t.id));
  await onAgentJoined(d, mediaSessionId, scopeOf(t), causedByObservationId);
  await d.event("transfer.completed", { transferId: t.id, kind: t.kind, destinationId: t.destinationId, externalLegId: legId,
    setupSeconds: seconds(t.initiatedAt, alertedAt), alertingSeconds: seconds(alertedAt, at), alertingPointBy: t.alertedAt ? "external-ringing" : "answer",
    maxSeconds: t.maxSeconds }, { ...scopeOf(t), causedByObservationId });
  await recheckSupervisions(d, t.interactionId, "transfer.completed", { external: true });
}

/**
 * Before it connected, the transfer fails. After it connected, with the caller still here, the caller is held again
 * and back on the originating queue with their age kept. Idempotent: the leave and the leg's end both arrive, in
 * either order.
 */
export async function onExternalGone(d: Decision, legId: string, causedByObservationId: string | null, callStatus: string | null): Promise<void> {
  const t = await transferOfExternalLeg(d, legId);
  if (!t) return onOutsideConsultGone(d, legId, causedByObservationId, callStatus);
  const scope = scopeOf(t);
  if (t.state === "offered") {
    // A never-answered leg's room leave can come before its final status: Twilio posted a busy participant's leave 75 ms
    // before `busy`. The leave says nothing about why, so it decides nothing: the final status does, and the timers stay
    // the backstop.
    if (callStatus === null) return;
    const cause: FailureCause = callStatus === "busy" ? "refused" : callStatus === "no-answer" ? "no-answer" : t.alertedAt ? "no-answer" : "setup";
    return failTransfer(d, t, cause, { providerStatus: callStatus });
  }
  if (t.state !== "completed" || t.externalEndedAt) return;
  const at = await clock(d);
  await d.tx.update(transfers).set({ externalEndedAt: at }).where(eq(transfers.id, t.id));
  await d.tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` })
    .where(and(eq(admissions.legId, legId), eq(admissions.role, "external"), eq(admissions.state, "admitted")));
  await d.event("transfer.external_ended", { transferId: t.id, externalLegId: legId, connectedSeconds: seconds(t.acceptedAt, at),
    capped: !!t.cappedAt, providerStatus: callStatus }, { ...scope, ...(causedByObservationId ? { causedByObservationId } : {}) });
  await decideRescue(d, t, causedByObservationId, true);
}

/**
 * With nothing from the room saying it is ending, an outside party's leave waits this long for the room's other facts
 * before the caller is rescued (re-decided by `sweepTransfers`).
 */
const RESCUE_GRACE_SECONDS = 2;
/**
 * A caller hanging up and an outside party hanging up arrive as separate webhooks in no fixed order, so this is
 * decided by what the room has reported (`roomEnding`), not by which fact came first. If the room has said nothing
 * yet it waits `RESCUE_GRACE_SECONDS`, and the sweep decides again.
 */
async function decideRescue(d: Decision, t: Transfer, causedByObservationId: string | null, first: boolean): Promise<void> {
  const scope = scopeOf(t);
  const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, t.interactionId)).for("update");
  const customer = interaction?.state === "live" ? await liveCustomer(d, t.interactionId) : undefined;
  const caused = causedByObservationId ? { causedByObservationId } : {};
  if (!customer || await roomEnding(d, customer.room.id, customer.leg.id)) {
    await d.event("transfer.rescue_not_needed", { transferId: t.id, why: customer ? "room-ending" : "call-over" }, { ...scope, ...caused });
    return;
  }
  if (first) {
    await d.event("transfer.rescue_deferred", { transferId: t.id, graceSeconds: RESCUE_GRACE_SECONDS }, { ...scope, ...caused });
    return;
  }
  const at = await clock(d);
  const routingGeneration = await reclaim(d, t.interactionId);
  if (!(await holdDecided(d, t.interactionId))) await holdCommand(d, scope, customer.leg.id, customer.room.id, true, causedByObservationId, "transfer");
  const [origin] = t.originVisitId ? await d.tx.select().from(queueVisits).where(eq(queueVisits.id, t.originVisitId)) : [];
  const queueId = origin?.queueId ?? await ensureDefaultQueue(d.tx, scope.tenantId, scope.clientId);
  const orderingAt = origin ? (origin.orderingAt ?? origin.enteredAt) : interaction.startedAt;
  const visitId = await openQueueVisit(d, scope, at, currentMaxWait(), { queueId, cause: "rescue", orderingAt, transferId: t.id });
  await d.tx.update(transfers).set({ rescueVisitId: visitId }).where(eq(transfers.id, t.id));
  await d.event("interaction.rescued", { cause: "transferee-departed", transferId: t.id, visitId, queueId, ageKept: true },
    { ...scope, routingGeneration, ...caused });
}
/** A deferred rescue whose grace has run out, on a call still live, not yet decided. */
const deferredRescueSql = sql`(t.kind = ${EXTERNAL_KIND} AND t.state = 'completed' AND t.external_ended_at IS NOT NULL AND t.rescue_visit_id IS NULL
  AND t.external_ended_at + ${RESCUE_GRACE_SECONDS} * interval '1 second' <= clock_timestamp() AND i.state = 'live'
  AND EXISTS (SELECT 1 FROM call_events ce WHERE ce.interaction_id = t.interaction_id AND ce.type = 'transfer.rescue_deferred' AND ce.payload->>'transferId' = t.id)
  AND NOT EXISTS (SELECT 1 FROM call_events ce WHERE ce.interaction_id = t.interaction_id AND ce.type = 'transfer.rescue_not_needed' AND ce.payload->>'transferId' = t.id))`;
async function resolveDeferredRescue(d: Decision, transferId: string): Promise<void> {
  const [t] = await d.tx.select().from(transfers).where(eq(transfers.id, transferId)).for("update");
  if (!t) return;
  const [still] = await d.tx.execute<{ due: boolean }>(sql`SELECT ${deferredRescueSql} AS due FROM transfers t JOIN interactions i ON i.id = t.interaction_id
    WHERE t.id = ${transferId}`);
  if (!still?.due) return;
  await decideRescue(d, t, null, false);
}

/** The destination's cap ran out on the engine clock: end the leg (the provider's `TimeLimit` is the backstop). */
async function capExternal(d: Decision, transferId: string): Promise<void> {
  const [t] = await d.tx.select().from(transfers).where(eq(transfers.id, transferId)).for("update");
  if (!t?.externalLegId) return;
  const [still] = await d.tx.execute<{ due: boolean }>(sql`SELECT ${cappedSql} AS due FROM transfers t WHERE t.id = ${transferId}`);
  if (!still?.due) return;
  await d.tx.update(transfers).set({ cappedAt: sql`clock_timestamp()` }).where(eq(transfers.id, t.id));
  const { terminateCommandId } = await releaseExternalLeg(d, scopeOf(t), t.externalLegId, "duration-cap");
  await d.event("transfer.external_capped", { transferId: t.id, externalLegId: t.externalLegId, maxSeconds: t.maxSeconds, terminateCommandId }, scopeOf(t));
}

export async function declineOffer(owner: EngineLease, args: { userId: string; agentSessionId: string; generation: number; interactionId: string }): Promise<DeclineResult> {
  return decide(owner, async d => {
    const session = await currentSession(d, args);
    if (!session) return { status: "refused", reason: "stale_session" } as const;
    const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, args.interactionId)).for("update");
    if (!interaction || interaction.tenantId !== session.tenantId || interaction.state !== "live") return { status: "ok" } as const;
    // A colleague declining a consult: it fails (refused, never a miss); the caller stays on the originator's hold.
    if (await declineConsult(d, interaction.id, session.userId)) return { status: "ok" } as const;
    const t = await openTransfer(d, interaction.id);
    if (t && (t.state === "offered" || t.state === "accepted") && t.targetUserId === session.userId) await failTransfer(d, t, "refused");
    else if (t && (t.returnState === "offered" || t.returnState === "accepted") && t.fromUserId === session.userId) await failReturn(d, t, "refused");
    else if (!t) {
      // A lead's assignment of it to this agent closes `declined`: not a miss, and the caller goes back to everyone.
      await declineAssignment(d, interaction.id, session.userId);
      await d.event("offer.declined", { agentSessionId: session.id, userId: session.userId, exclusionSeconds: DECLINE_EXCLUSION_SECONDS },
        { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id, agentSessionGeneration: session.generation });
    }
    return { status: "ok" } as const;
  });
}

/** `hangUp` asks: did this session hand the call on? Its Hang up must not end the caller's call. */
export async function transferredAway(d: Decision, legIds: string[]): Promise<boolean> {
  if (!legIds.length) return false;
  const rows = await d.tx.select({ id: transfers.id }).from(transfers).where(inArray(transfers.fromLegId, legIds)).limit(1);
  return rows.length > 0;
}
