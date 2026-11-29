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
 * Blind transfer (`00` §2.4 failed-transfer row; `02` v4 §4.12 TX-3 … TX-7,
 * §3.4 timers; ruling 19).
 *
 * **To an agent (TX-3).** In ONE decision: the originator's admission is
 * withdrawn and their leg's termination queued (their talk ends; the console
 * goes to wrap-up), the caller is held (waiting treatment — Twilio's hold
 * music), the routing generation moves, and a direct offer is made to the
 * target, marked as a transfer with the sender's name and note. The TX-5
 * return reservation is placed on the originator in the same row: for 40 s
 * they are a return target and receive no other work.
 *
 * TX-4's two timers, reported separately:
 *  - **setup** (10 s): from `transfer.initiated` to the alerting point — the
 *    target's console was handed the ringing card (its offers poll returned
 *    it, `noteTransferAlerting`), or the target accepted;
 *  - **alerting** (20 s): from the alerting point to the accept. It is the
 *    same timer as the direct offer's timeout, so the two cannot disagree.
 * After the accept, the target's join must be confirmed within 10 s
 * (connect, §3.4's connecting timeout).
 *
 * **Failure (TX-6)**: setup timeout, alerting timeout, refusal, a failed
 * connect — or the target's session ending. Exactly two steps:
 *  1. back to the originator, if eligible: a forced direct delivery (the
 *     console auto-accepts it) carrying the reason, bounded by its own 10 s to
 *     accept and 10 s to connect so a console that never takes it cannot
 *     strand the caller;
 *  2. otherwise — or when that return fails — a NEW visit on the originating
 *     queue, age kept (`queue_visits.ordering_at`), which max wait then
 *     protects like any other visit.
 * Every failure is `transfer.failed{kind, cause, returnTarget, alertingSeconds, setupSeconds}`.
 *
 * **To a queue (TX-7)**: a new visit on that queue with a new entry time;
 * the transfer is complete when the visit opens. Max wait applies to it.
 *
 * Not built, stated rather than implied: segments (SG-2's
 * `awaiting-transfer-resolution` has no segment table to live in yet — the
 * `transfers` row carries the facts it needs), `not_ready` statuses and
 * supervisor force, and the per-queue `returnReservation` switch (always on,
 * the Codefox default).
 *
 * **To an external number (TX-8 anchored, `05` TR-1 … TR-4; slice 3b).** The
 * same decision as an agent transfer — the sender's talk ends, the caller is
 * held, the TX-5 reservation is placed — but the target is an allowlisted
 * destination, and the decision also originates the external leg into the
 * caller's own conference (`external-transfer.ts`). TX-4's timers are the same
 * two: **setup** runs to the external endpoint alerting (Twilio's `ringing`
 * status for that leg, `leg.ringing`), **alerting** from there to the answer,
 * which for a participant IS its confirmed join (`member.joined`). On the join
 * the caller is unheld and the transfer completes — kind `external-anchored`,
 * the one Twilio can do (TR-2: a kind, not an outcome). A leg that ends before
 * it joins (busy → `refused`, no-answer, failed) or a timer that runs out
 * fails the transfer exactly as above: TX-6's return to the sender or the
 * originating queue. After it connected, the external party leaving first
 * rescues the caller (TX-2: held, and back on the originating queue with age
 * kept); the customer leaving first ends the external leg (TX-1); and the
 * destination's cap ends the leg on the engine clock (and at the provider,
 * `TimeLimit`), which then rescues the caller the same way.
 *
 * The timers below are TX-4's, the same on every install. They are not settings yet: setup plus alerting is also the
 * ring timeout the carrier is sent for an outside number (`EXTERNAL_RING_TIMEOUT_SECONDS`), so changing them changes a
 * provider-facing timeout that a real call has to prove.
 */
export const TRANSFER_SETUP_SECONDS = 10;
export const TRANSFER_ALERTING_SECONDS = 20;
export const TRANSFER_CONNECT_SECONDS = 10;
export const RETURN_RESERVATION_SECONDS = 40;
/** A return is auto-accepted by the originator's console; this bounds a console that never does. */
export const RETURN_DELIVERY_SECONDS = 10;
/** `02` §3.4 per-interaction exclusion, for an ordinary offer the agent declined. */
export const DECLINE_EXCLUSION_SECONDS = 60;
export const TRANSFER_NOTE_MAX = 280;

export type TransferTarget = { kind: "agent"; userId: string } | { kind: "queue"; queueId: string } | { kind: "external"; destinationId: string };
export type TransferResult = { status: "accepted"; transferId: string }
  | { status: "refused"; reason: "stale_session" | "not_your_call" | "call_ended" | "not_connected" | "consult_open" | OutsideRefusalReason };
export type DeclineResult = { status: "ok" } | { status: "refused"; reason: "stale_session" };
type Transfer = typeof transfers.$inferSelect;
type Scope = { tenantId: string; clientId: string; interactionId: string };
type FailureCause = "setup" | "no-answer" | "refused" | "connect";
/** The kinds whose sender keeps a TX-5 return reservation. */
const RESERVING_KINDS = ["agent", EXTERNAL_KIND];

// ---------------------------------------------------------------- who is available

export type AgentState = "available" | "busy" | "away" | "offline";
/**
 * An agent's state for TX-3 and the transfer picker, from facts the engine
 * already holds. Busy — on a live call, connecting, the target of an open
 * transfer or of a lead's open assignment (0037), holding a return
 * reservation, or in wrap-up (their last call ended within the tenant's wrap-up
 * window, 0080, with no wrap-up recorded since) — is decided before liveness, because a
 * console on a call stops polling. Away (0037): set Away (missed calls) by
 * two missed offers, though the console still polls. Offline: no active
 * session, or no poll within the staffed window (MW-2's test).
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
          WHERE e.interaction_id = l.interaction_id AND e.type = 'wrapup.recorded' AND ws.user_id = ${userColumn} AND e.recorded_at >= l.started_at)))`;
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
/** TX-5: this user holds a live return reservation (or a return is being delivered to them). */
export function reservedSql(userColumn: unknown, exceptInteraction?: unknown) {
  const except = exceptInteraction ? sql`AND t.interaction_id <> ${exceptInteraction}` : sql``;
  return sql`EXISTS (SELECT 1 FROM transfers t WHERE t.from_user_id = ${userColumn} AND t.kind IN ('agent', ${EXTERNAL_KIND}) ${except}
    AND ((t.state IN ('offered', 'accepted') AND t.reservation_until > clock_timestamp()) OR t.return_state IN ('offered', 'accepted')))`;
}

/** The transfer picker's agents: everyone who has held an agent session in the tenant, but the asker. */
export async function transferTargets(q: DbOrTx, tenantId: string, exceptUserId: string) {
  return q.execute<{ userId: string; name: string; state: AgentState }>(sql`SELECT u.id AS "userId", u.name, ${agentStateSql(sql`u.id`)} AS state
    FROM users u WHERE u.id <> ${exceptUserId} AND EXISTS (SELECT 1 FROM agent_sessions s WHERE s.user_id = u.id AND s.tenant_id = ${tenantId})
    ORDER BY u.name, u.id LIMIT 200`);
}

// ---------------------------------------------------------------- initiating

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
  // REVIEW-2 IA: an outside number with no rate is refused at once; its rate is looked up in the background (never in
  // this request), so the next try finds it.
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
    // Plan 03 P1: an outbound call still ringing has nobody to hand on yet.
    if (await ringingOutbound(d, interaction.id)) return { status: "refused", reason: "not_connected" } as const;
    // Stage 5c: no blind transfer while a consult (or three-way) is open — Hand over, Back to caller or Leave first.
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
      // TX-3: never H1–H7 — a target who is busy, in wrap-up or offline refuses.
      const [row] = await tx.execute<{ state: AgentState; member: boolean }>(sql`SELECT ${agentStateSql(args.target.userId)} AS state,
        EXISTS (SELECT 1 FROM agent_sessions s WHERE s.user_id = ${args.target.userId} AND s.tenant_id = ${session.tenantId}) AS member`);
      if (!row.member || row.state !== "available") return { status: "refused", reason: "target_unavailable" } as const;
    } else if (args.target.kind === "queue") {
      // TX-13: a queue of another client is refused, never "disabled".
      const queue = await queueOfClient(tx, args.target.queueId, interaction.clientId);
      if (!queue) return { status: "refused", reason: "target_unavailable" } as const;
      queueId = queue.id;
    } else {
      // TR-3/TR-4 destination controls: only this client's allowlist, never a
      // typed number; caller ID is the number the customer dialled; and the
      // M1 concurrency and daily bounds (`external-transfer.ts`).
      const destination = await destinationOf(tx, args.target.destinationId, interaction.clientId);
      const from = destination ? await callerIdOf(tx, interaction.id, interaction.clientId) : null;
      const capacity = destination && from ? await externalCapacity(tx, interaction.clientId, destination, from) : null;
      if (!destination || !from || capacity) {
        await d.event("transfer.external_refused", { destinationId: args.target.destinationId, reason: !destination ? "destination" : !from ? "caller-id" : capacity,
          agentSessionId: session.id }, { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id });
        // REVIEW-2 m6, and the truth sweep: each refusal its own reason, never "unavailable" for all.
        return { status: "refused", reason: outsideReason(!destination ? "destination" : !from ? "caller-id" : capacity!) } as const;
      }
      external = { destination, from };
    }
    const scope: Scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
    const routingGeneration = interaction.routingGeneration + 1;
    await tx.update(interactions).set({ routingGeneration }).where(eq(interactions.id, interaction.id));
    // TX-5: the originator's talk ends in this decision. The admission goes
    // first, so the leg's own `member.left` takes no re-attach path.
    await tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` }).where(eq(admissions.id, mine.admission.id));
    const termination = await queueTermination(d, scope, mine.leg.id);
    // Waiting treatment: the caller alone in a started room hears silence.
    const hold = await holdDecided(d, interaction.id) ? null : await holdCommand(d, scope, customer.leg.id, customer.room.id, true, null, "transfer");
    const [origin] = await tx.select().from(queueVisits).where(eq(queueVisits.interactionId, interaction.id))
      .orderBy(desc(queueVisits.createdAt), desc(queueVisits.enteredAt)).limit(1);
    const at = await clock(d), id = newId("trf");
    const toAgent = args.target.kind === "agent";
    // Both kinds wait on a target, with TX-4's timers and TX-5's reservation.
    const offered = toAgent || !!external;
    const kind = external ? EXTERNAL_KIND : args.target.kind;
    const maxSeconds = external ? external.destination.maxMinutes * 60 : null;
    // The external leg is originated in this same decision: its command is committed with the transfer (CMD-2).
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
      // TX-7: a new visit, new entry time (the target queue's default carry-over).
      const visitId = await openQueueVisit(d, scope, at, currentMaxWait(), { queueId: queueId!, cause: "transfer", transferId: id });
      await d.event("transfer.completed", { transferId: id, kind: "queue", queueId, visitId }, { ...scope, routingGeneration });
    }
    // Stage 5e: the scope recheck in this decision — the sender's leg is gone, so a whisper to her drops to listen;
    // an external-anchored transfer ends monitoring (plan 04 §7).
    await recheckSupervisions(d, interaction.id, "transfer.initiated", { external: !!external });
    return { status: "accepted", transferId: id } as const;
  });
}

// ---------------------------------------------------------------- the target, and the return

/**
 * Called from the accept decision: may THIS user take this call now, given
 * any transfer on it? Records the target's accept (TX-4: the alerting timer
 * stops here) or the originator's taking of the return. An ordinary offer is
 * refused to a user who holds a return reservation (TX-5: no other work).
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
    if (t.state === "accepted") return true; // a re-accept inside the connect window; the timer is not reset
    const [live] = await tx.execute<{ ok: boolean }>(sql`SELECT (CASE WHEN alerted_at IS NULL
      THEN initiated_at + ${TRANSFER_SETUP_SECONDS} * interval '1 second' > clock_timestamp()
      ELSE alerted_at + ${TRANSFER_ALERTING_SECONDS} * interval '1 second' > clock_timestamp() END) AS ok FROM transfers WHERE id = ${t.id}`);
    if (live?.ok !== true) return false; // the sweep fails it on its own timer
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

/** Called from the join decision: only the party the transfer is waiting for may join now. */
export async function transferAdmitsJoin(d: Decision, interactionId: string, userId: string): Promise<boolean> {
  const t = await openTransfer(d, interactionId);
  if (!t) return true;
  if (t.state === "accepted") return t.targetUserId === userId;
  if (t.state === "offered") return false;
  return t.returnState === "accepted" && t.fromUserId === userId;
}

/** An agent's join was confirmed: a transfer completes, or a return lands. */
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

// ---------------------------------------------------------------- failure and the return path

/** TX-6 step 1's test: the originator's session is authoritative and healthy,
 * they are on no other call and are no one else's target, and either the
 * reservation still holds or they are idle and polling. */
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

/** Ownership moves: a new generation, and any admitted-but-unconfirmed agent is withdrawn (a late join takes the obsolete-leg path)
 * and, review EB A1, her leg ended (`terminateWithdrawnAgentLegs`). */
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

/** TX-6 step 2: a new visit on the originating queue, age kept. */
async function openReturnVisit(d: Decision, t: Transfer, scope: Scope, at: Date): Promise<string> {
  const [origin] = t.originVisitId ? await d.tx.select().from(queueVisits).where(eq(queueVisits.id, t.originVisitId)) : [];
  const [interaction] = await d.tx.select({ startedAt: interactions.startedAt }).from(interactions).where(eq(interactions.id, t.interactionId));
  const queueId = origin?.queueId ?? await ensureDefaultQueue(d.tx, scope.tenantId, scope.clientId);
  const orderingAt = origin ? (origin.orderingAt ?? origin.enteredAt) : interaction.startedAt;
  return openQueueVisit(d, scope, at, currentMaxWait(), { queueId, cause: "transfer-return", orderingAt, transferId: t.id });
}

export async function failTransfer(d: Decision, t: Transfer, cause: FailureCause, detail: Record<string, unknown> = {}): Promise<void> {
  const scope = { tenantId: t.tenantId, clientId: t.clientId, interactionId: t.interactionId };
  const routingGeneration = await reclaim(d, t.interactionId);
  // An external leg still ringing (or joining late) is no longer wanted.
  const released = t.externalLegId ? await releaseExternalLeg(d, scope, t.externalLegId, `transfer-failed:${cause}`) : null;
  const at = await clock(d);
  const eligible = await originatorEligible(d, t);
  await d.tx.update(transfers).set({ state: "failed", failureCause: cause, resolvedAt: at, returnTarget: eligible ? "originator" : "queue",
    returnState: eligible ? "offered" : null, returnOfferedAt: eligible ? at : null }).where(eq(transfers.id, t.id));
  // Setup runs to the alerting point (or to the failure, when it never came);
  // alerting from there to the accept (or the failure). Never from `initiated`.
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
  // 0037 (MS-2 family 8): a direct transfer the target's console was handed and that ran out unanswered is the
  // target's miss. Never a refusal, a failed connect or one that never reached them.
  if (t.kind === "agent" && cause === "no-answer" && t.alertedAt && t.targetUserId) {
    const [target] = await d.tx.execute<{ id: string }>(sql`SELECT id FROM agent_sessions WHERE user_id = ${t.targetUserId} AND state = 'active'`);
    if (target) await countMiss(d, target.id, { interactionId: t.interactionId, transferId: t.id });
  }
  await recheckSupervisions(d, t.interactionId, "transfer.failed");
}

/** The originator did not take the return (declined, never accepted, or never connected): step 2. */
export async function failReturn(d: Decision, t: Transfer, cause: "no-answer" | "refused" | "connect"): Promise<void> {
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
  // TX-1: an external leg still ringing ends with the call (`endExternalLegs` also runs on close).
  if (target && t.externalLegId) await releaseExternalLeg(d, scope, t.externalLegId, "call-ended");
  await d.tx.update(transfers).set(target ? { state: "cancelled", resolvedAt: sql`clock_timestamp()` }
    : { returnState: "cancelled", returnResolvedAt: sql`clock_timestamp()` }).where(eq(transfers.id, t.id));
  await d.event("transfer.cancelled", { transferId: t.id, reason: "call-ended", phase: target ? "target" : "return" }, scope);
}

/** The engine tick: every open transfer whose timer ran out, whose party left, or whose call ended. */
export async function sweepTransfers(owner: EngineLease): Promise<void> {
  const due = await db.execute<{ id: string }>(sql`SELECT t.id FROM transfers t JOIN interactions i ON i.id = t.interaction_id
    WHERE (t.state IN ('offered', 'accepted') OR t.return_state IN ('offered', 'accepted')) AND ${dueSql}
    ORDER BY t.initiated_at LIMIT 50`);
  for (const row of due) await tickItem(owner, "transfer", row.id, () => decide(owner, d => resolveDue(d, row.id)));
  // 5f review I2: an outside party's leave the room said nothing about, its grace run out — decided again.
  const deferred = await db.execute<{ id: string }>(sql`SELECT t.id FROM transfers t JOIN interactions i ON i.id = t.interaction_id WHERE ${deferredRescueSql}
    ORDER BY t.external_ended_at LIMIT 50`);
  for (const row of deferred) await tickItem(owner, "transfer-rescue", row.id, () => decide(owner, d => resolveDeferredRescue(d, row.id)));
  // An anchored external leg past its destination's cap: ended on the engine clock.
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

// ---------------------------------------------------------------- the external leg (0018)

async function transferOfExternalLeg(d: Decision, legId: string): Promise<Transfer | undefined> {
  const [t] = await d.tx.select().from(transfers).where(eq(transfers.externalLegId, legId)).for("update");
  return t;
}
const scopeOf = (t: Transfer) => ({ tenantId: t.tenantId, clientId: t.clientId, interactionId: t.interactionId });

/** TX-4's alerting point for an external target: its endpoint is ringing (Twilio `ringing` for that leg). */
export async function onExternalRinging(d: Decision, legId: string, causedByObservationId: string): Promise<void> {
  const t = await transferOfExternalLeg(d, legId);
  await d.tx.update(legs).set({ state: "ringing" }).where(and(eq(legs.id, legId), eq(legs.state, "pending")));
  // Stage 5f: a leg no transfer owns is an outside consult's.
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

/** The external party answered — for a participant, its confirmed join: the caller is unheld and the transfer completes. */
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
 * The external leg left the room or ended. Before it connected, that is the
 * transfer failing (busy is the endpoint refusing; Twilio's own ring timeout
 * is `no-answer`; anything else is setup or no-answer by whether it had
 * alerted). After it connected, and with the caller still here, it is TX-2:
 * the caller is never stranded — held again, and back on the originating
 * queue as a new visit with its age kept. Idempotent: the leave and the leg's
 * end both arrive, in either order.
 */
export async function onExternalGone(d: Decision, legId: string, causedByObservationId: string | null, callStatus: string | null): Promise<void> {
  const t = await transferOfExternalLeg(d, legId);
  if (!t) return onOutsideConsultGone(d, legId, causedByObservationId, callStatus);
  const scope = scopeOf(t);
  if (t.state === "offered") {
    // tw-callee (real Twilio, int_ecy2LsFRUvnLPgJB): a never-answered leg's room leave can come before its final status —
    // Twilio posted a busy participant's leave 75 ms before `busy`. The leave says nothing about why, so it decides
    // nothing: the final status does, and the setup / alerting timers stay the backstop for one that never comes.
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

/** 5f review I2: with nothing from the room saying it is ending, an outside party's leave waits this long for the room's
 * other facts before the caller is rescued (re-decided by `sweepTransfers`). */
export const RESCUE_GRACE_SECONDS = 2;
/**
 * TX-1 or TX-2, after the outside party left a completed transfer: the caller hanging up ends the room, and every other
 * member's leave, the outside leg's own call status and the caller's leave arrive on separate webhooks in no fixed order
 * (5f, real Twilio: the outside leave applied first; the review's I2: its call status `completed` could be). So it is
 * decided by what the room has reported (`roomEnding`) — not by which fact came first. If the room has said nothing yet
 * the decision waits `RESCUE_GRACE_SECONDS` (the caller hears silence that long) and the sweep makes it again; a real
 * hang-up by the outside party is then rescued: held again, back on the originating queue, age kept.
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

// ---------------------------------------------------------------- decline

/** TX-6 "refuses": a transfer target declines; an originator may decline a return; an ordinary offer may be declined too. */
export async function declineOffer(owner: EngineLease, args: { userId: string; agentSessionId: string; generation: number; interactionId: string }): Promise<DeclineResult> {
  return decide(owner, async d => {
    const session = await currentSession(d, args);
    if (!session) return { status: "refused", reason: "stale_session" } as const;
    const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, args.interactionId)).for("update");
    if (!interaction || interaction.tenantId !== session.tenantId || interaction.state !== "live") return { status: "ok" } as const;
    // Stage 5c: a colleague declining a consult — it fails (refused, never a miss); the caller stays on the originator's hold.
    if (await declineConsult(d, interaction.id, session.userId)) return { status: "ok" } as const;
    const t = await openTransfer(d, interaction.id);
    if (t && (t.state === "offered" || t.state === "accepted") && t.targetUserId === session.userId) await failTransfer(d, t, "refused");
    else if (t && (t.returnState === "offered" || t.returnState === "accepted") && t.fromUserId === session.userId) await failReturn(d, t, "refused");
    else if (!t) {
      // 0037: a lead's assignment of it to this agent closes `declined` — not a miss — and the caller goes back to everyone.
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
