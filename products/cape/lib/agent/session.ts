import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { admissions, interactions, legs, mediaSessions } from "@/lib/db/schema/engine";
import { operations } from "@/lib/db/schema/executor";
import { departingAgentSql } from "@/lib/engine/reattach";
import { externalPresentSql } from "@/lib/engine/external-transfer";
import { visitOfferableSql } from "@/lib/engine/voicemail";
import { agentSessions, clients } from "@/lib/db/schema/scope";
import { DECLINE_EXCLUSION_SECONDS, reservedSql, TRANSFER_SETUP_SECONDS } from "@/lib/engine/transfer";
import { ownWorkSql, pendingOfflineJsonSql, pendingOfflineSql, type PendingOffline } from "@/lib/engine/agent-status";
import { HOLD_CAP_SECONDS } from "@/lib/engine/hold-spans";
import { ASSIGN_UNDELIVERED_SECONDS } from "@/lib/engine/assign-rules";
import type { FennecContact } from "@/lib/db/schema/fennec";
import { offerContact } from "@/lib/fennec/contact-view";
import { displayCallerNumber } from "@/lib/calls/display";
import { consultForMeSql, consultOfferSql, consultReattachSql, consultReleasedSql } from "@/lib/engine/consult";

/**
 * MW-2's *staffed* evidence: the console's own poll. A liveness timestamp, not
 * a decision — it changes no authority, so the read path writes it directly
 * (the single writer still owns every state the session has).
 */
export async function touchAgentSession(agentSessionId: string): Promise<void> {
  await db.update(agentSessions).set({ lastHeartbeatAt: sql`clock_timestamp()` })
    .where(and(eq(agentSessions.id, agentSessionId), eq(agentSessions.state, "active")));
}

/**
 * CC-25: the console session this user's open console holds now (a new claim ends the one before, SP-3), for an MCP
 * call on her live call — the same ref her console would send. Null when no console of hers is signed in.
 */
export async function liveAgentSession(userId: string): Promise<{ agentSessionId: string; generation: number } | null> {
  const [session] = await db.select({ agentSessionId: agentSessions.id, generation: agentSessions.generation }).from(agentSessions)
    .where(and(eq(agentSessions.userId, userId), eq(agentSessions.state, "active"))).orderBy(sql`${agentSessions.generation} DESC`).limit(1);
  return session ?? null;
}

/** The session, when it is still this user's current one. */
export async function currentAgentSession(userId: string, agentSessionId: string, generation: number) {
  const [session] = await db.select().from(agentSessions).where(and(eq(agentSessions.id, agentSessionId),
    eq(agentSessions.userId, userId), eq(agentSessions.state, "active"), eq(agentSessions.generation, generation)));
  return session ?? null;
}

/**
 * Why a console's session is no longer current. A session a lead forced
 * offline (0017) answers with the reason and the lead's name, so the console
 * can say so calmly; anything else — replaced by a newer console, or a ref
 * that is not this user's — is `stale_session`, as before.
 */
export type SessionGone = { code: "forced_offline"; reason: string; byName: string } | { code: "stale_session" };
export async function sessionGone(userId: string, agentSessionId: string, generation: number): Promise<SessionGone> {
  const [row] = await db.execute<{ reason: string; by_name: string }>(sql`SELECT s.forced_offline_reason AS reason,
    COALESCE(NULLIF(u.name, ''), u.email) AS by_name FROM agent_sessions s JOIN users u ON u.id = s.forced_offline_by
    WHERE s.id = ${agentSessionId} AND s.user_id = ${userId} AND s.generation = ${generation} AND s.state = 'ended'`);
  return row ? { code: "forced_offline", reason: row.reason, byName: row.by_name } : { code: "stale_session" };
}

/** A lead's forced offline queued on this user's current session (0016), for the console to say so. */
export async function pendingOffline(userId: string): Promise<PendingOffline | null> {
  const [row] = await db.execute<{ pending: PendingOffline | null }>(sql`SELECT ${pendingOfflineJsonSql(userId)} AS pending`);
  return row?.pending ?? null;
}

/**
 * The agent's hold on the call this session is on, for the console's hold dial
 * (EC design pass Phase 1): `requested` until the provider confirms it
 * (`held_confirmed_at`: Twilio's `member.held`, Telnyx's read-back — the same
 * column), and the seconds left before the 1-hour cap sends the caller back to
 * the queue (rounded up: a countdown reads 60:00 for its first second). Counted from `requested_at` on the database's clock, the one the
 * cap sweep (`sweepHoldCaps`) uses, so the dial cannot disagree with the engine.
 * Any open hold on the call that is not being resumed, whatever its cause:
 * an agent's Hold on a re-attach or transfer span still open adopts that
 * span (review 1b I4), and the cap applies to it too.
 */
export type AgentHold = { state: "requested" | "confirmed"; capInSeconds: number }
  /**
   * Review F5 (screens I1): the latest hold or resume on her call failed at the provider. `hold`: the caller was never
   * put on hold (unless the provider confirmed it after all, which reads `confirmed`) and can hear her. `resume`: the
   * caller may still be on hold — the span is still open, with its confirmation and the cap's count.
   */
  | { state: "failed"; failed: "hold" } | { state: "failed"; failed: "resume"; confirmed: boolean; capInSeconds: number };
export async function agentHold(agentSessionId: string): Promise<AgentHold | null> {
  const [row] = await db.execute<{ confirmed: boolean; cap_in_seconds: number; resuming: boolean; op_kind: string | null; op_state: string | null }>(sql`SELECT
    s.held_confirmed_at IS NOT NULL AS confirmed, s.unhold_requested_at IS NOT NULL AS resuming,
    GREATEST(0, ceil(${HOLD_CAP_SECONDS} - extract(epoch FROM clock_timestamp() - s.requested_at)))::int AS cap_in_seconds,
    o.kind AS op_kind, o.state AS op_state
    FROM hold_spans s
    JOIN interactions i ON i.id = s.interaction_id AND i.state = 'live'
    JOIN admissions a ON a.interaction_id = i.id AND a.role = 'agent' AND a.state = 'admitted' AND a.routing_generation = i.routing_generation
    JOIN legs l ON l.id = a.leg_id AND l.agent_session_id = ${agentSessionId}
    LEFT JOIN LATERAL (SELECT o.kind, o.state FROM operations o WHERE o.interaction_id = i.id AND o.kind IN ('hold-customer', 'unhold-customer')
      ORDER BY o.created_at DESC, o.id DESC LIMIT 1) o ON true
    WHERE s.closed_at IS NULL
    ORDER BY s.requested_at DESC LIMIT 1`);
  if (!row) return null;
  const failed = row.op_state === "failed";
  if (row.resuming) return failed && row.op_kind === "unhold-customer"
    ? { state: "failed", failed: "resume", confirmed: row.confirmed, capInSeconds: Number(row.cap_in_seconds) } : null;
  if (failed && row.op_kind === "hold-customer" && !row.confirmed) return { state: "failed", failed: "hold" };
  return { state: row.confirmed ? "confirmed" : "requested", capInSeconds: Number(row.cap_in_seconds) };
}

/**
 * Orchestrator ruling: the console shows On call only once the server confirms her join. Her browser leg
 * being answered proves nothing on Telnyx — its one fetch of agent-join can fail in transit, and the leg is answered
 * anyway and hung up 4 s later with nobody in the room. For this session's latest accept (or dial) on the call:
 * `joined` — the leg that accept's join decided is confirmed in the room (its admit operation effected, by the
 * member's callback or the participant read — Twilio's participant-join effects the same operation) and still up;
 * `left` — it was confirmed and has since gone; null — never confirmed, so a leg that ends now never connected.
 * An earlier accept's leg (a transfer's return, a second try) does not count: legs start after their token.
 */
export type AgentLeg = "joined" | "left" | null;
export async function agentLeg(agentSessionId: string, interactionId: string): Promise<AgentLeg> {
  const [row] = await db.execute<{ up: boolean | null }>(sql`SELECT bool_or(a.state = 'admitted' AND l.state <> 'ended') AS up
    FROM admissions a JOIN operations o ON o.id = a.operation_id AND o.state = 'effected'
    JOIN legs l ON l.id = a.leg_id AND l.agent_session_id = ${agentSessionId}
    WHERE a.interaction_id = ${interactionId} AND a.role = 'agent'
      AND l.started_at >= (SELECT max(jt.created_at) FROM join_tokens jt WHERE jt.agent_session_id = ${agentSessionId} AND jt.interaction_id = ${interactionId})`);
  return row?.up === true ? "joined" : row?.up === false ? "left" : null;
}

/** The call's unresolved transfer, if any: its target side or its return (0012). */
const openTransferSql = (interactionId: unknown) => sql`(SELECT t.id FROM transfers t WHERE t.interaction_id = ${interactionId}
  AND (t.state IN ('offered', 'accepted') OR t.return_state IN ('offered', 'accepted')) LIMIT 1)`;

/** A returned transfer's reason, in the console's three words: a failed connect after an accept reads as "setup". */
export type ReturnedCause = "no-answer" | "refused" | "setup";

/**
 * Live calls in the session's tenant with a confirmed customer in the room and no
 * current agent. M1 has one queue and no offer groups: every available agent sees
 * every waiting call, and the first join wins (the join decision refuses the
 * second). Read-only; it authorises nothing.
 *
 * Transfers (0012): a call in blind transfer is offered only to its target,
 * marked `transfer` with the sender's name and note; a failed transfer's
 * return only to its originator, marked `returned` with the reason; a user
 * holding a return reservation sees no other call (TX-5); and an ordinary
 * offer this user declined stays hidden from them for 60 s (§3.4 exclusion).
 *
 * `callerNumber` (plan 02 P1): the caller's number as people read it, or null
 * when it was withheld or not a number (the offer card says which, from the
 * history read). Formatted here, so the console never ships the numbering plan.
 *
 * Queue control (0037, plan 04 Phase 1): a call a lead assigned (or pulled) is
 * offered to its target only, marked `assignment` with its kind and the lead's
 * name; an agent set Away (missed calls) is offered nothing new — only what is
 * already theirs, as with a queued forced offline. Offers come in the lead's
 * priority first, then by the age the waiting visit keeps
 * (`COALESCE(ordering_at, entered_at)`): a caller sent back to the queue keeps
 * their place, and one transferred to a queue joins it at the back (TX-7).
 */
export async function listOffers(tenantId: string, userId?: string) {
  const open = openTransferSql(interactions.id);
  const me = userId ?? null;
  const waiting = (column: "priority" | "ordering") => sql.raw(column === "priority" ? "v.priority" : "COALESCE(v.ordering_at, v.entered_at)");
  const visit = (column: "priority" | "ordering") => sql`(SELECT ${waiting(column)} FROM queue_visits v WHERE v.interaction_id = ${interactions.id} AND v.state = 'waiting')`;
  const rows = await db.select({ interactionId: interactions.id, label: clients.name, waitingSince: interactions.startedAt,
    ...numberOf(interactions.id),
    callerE164: sql<string | null>`(SELECT cn.e164 FROM caller_numbers cn WHERE cn.interaction_id = ${interactions.id} AND cn.number_class = 'presented')`,
    // Plan 06 P3: who Fennec has on the caller's number, as the background lookup last heard (never asked here).
    // An answer only (`fetched_at`): a row Fennec never answered for is "not known", never "not in Fennec".
    fennec: sql<FennecContact[] | null>`(SELECT CASE WHEN m.fetched_at IS NOT NULL THEN m.matches END FROM caller_numbers cn JOIN contact_matches m ON m.client_id = ${interactions.clientId}
      AND m.e164 = cn.e164 WHERE cn.interaction_id = ${interactions.id} AND cn.number_class = 'presented')`,
    // SP-4: this user's own agent leg left this call — a reload or a drop — so
    // the console should re-attach at once rather than wait for a click. A leg
    // this user handed on by transfer, or that the hold cap took away, is not theirs to re-attach to.
    reattach: userId ? sql<boolean>`(${open} IS NULL AND EXISTS (SELECT 1 FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id
      WHERE l.interaction_id = ${interactions.id} AND l.role = 'agent' AND s.user_id = ${userId}
        AND NOT EXISTS (SELECT 1 FROM transfers tt WHERE tt.from_leg_id = l.id) AND NOT ${consultReleasedSql(sql`l.id`)}
        AND NOT EXISTS (SELECT 1 FROM call_events ce WHERE ce.interaction_id = l.interaction_id AND ce.type = 'hold.capped'
          AND ce.payload->'agentLegIds' ? l.id)))` : sql<boolean>`false`,
    transfer: sql<{ fromName: string; note: string | null } | null>`(SELECT json_build_object('fromName', u.name, 'note', t.note)
      FROM transfers t JOIN users u ON u.id = t.from_user_id WHERE t.id = ${open} AND t.state IN ('offered', 'accepted'))`,
    returned: sql<{ cause: ReturnedCause; refused?: string } | null>`(SELECT json_strip_nulls(json_build_object('cause', CASE t.failure_cause WHEN 'connect' THEN 'setup' ELSE t.failure_cause END,
        'refused', (SELECT oc.failure_reason FROM commands oc WHERE oc.id = t.originate_command_id AND oc.failure_reason LIKE 'provider_country_blocked%')))
      FROM transfers t WHERE t.id = ${open} AND t.return_state IN ('offered', 'accepted'))`,
    assignment: sql<{ kind: "assign" | "pull"; byName: string } | null>`(SELECT json_build_object('kind', oa.kind, 'byName', COALESCE(NULLIF(ob.name, ''), ob.email))
      FROM offer_assignments oa JOIN users ob ON ob.id = oa.by_user_id WHERE oa.interaction_id = ${interactions.id} AND oa.state = 'offered' AND oa.target_user_id = ${me})`,
    priority: sql<number>`COALESCE(${visit("priority")}, 0)::int`,
    // Stage 5c: a colleague's consult ask — the caller on hold, the asker still on the call.
    consult: userId ? consultOfferSql(interactions.id, me) : sql<{ fromName: string; note: string | null } | null>`NULL` })
    .from(interactions)
    .innerJoin(clients, eq(clients.id, interactions.clientId))
    .innerJoin(mediaSessions, and(eq(mediaSessions.interactionId, interactions.id), eq(mediaSessions.kind, "main-customer"), eq(mediaSessions.state, "open")))
    .innerJoin(legs, and(eq(legs.interactionId, interactions.id), eq(legs.role, "customer")))
    .innerJoin(admissions, and(eq(admissions.legId, legs.id), eq(admissions.state, "admitted")))
    // Only a customer Twilio has confirmed is in the room. Before that the
    // customer's join is execution-unknown, and the executor refuses to change
    // the room under it — so offering the call would only produce a failed accept.
    .innerJoin(operations, and(eq(operations.id, admissions.operationId), eq(operations.state, "effected")))
    .where(and(eq(interactions.tenantId, tenantId), eq(interactions.state, "live"),
      sql`${legs.state} <> 'ended'`,
      // Stage 5c: an agent on the call hides it from everyone — but the colleague a consult asks, and the consult's
      // originator whose line dropped (inside her 45 s), are offered it beside the agent who is there.
      sql`(NOT EXISTS (SELECT 1 FROM admissions a WHERE a.media_session_id = ${mediaSessions.id} AND a.role = 'agent'
        AND a.state = 'admitted' AND a.routing_generation = ${interactions.routingGeneration})
        OR ${consultForMeSql(interactions.id, me)} OR ${consultReattachSql(interactions.id, me)})`,
      sql`NOT ${departingAgentSql(mediaSessions.id)}`,
      // 0018: a caller talking to (or being connected to) an external party is not waiting for an agent.
      sql`NOT ${externalPresentSql(mediaSessions.id)}`,
      // MW-1/MW-6: no offer at or after max wait, and none for a timed-out caller.
      visitOfferableSql(interactions.id),
      // A queued forced offline, or Away (missed calls): no new work, only what is already theirs.
      sql`((NOT ${pendingOfflineSql(me)} AND NOT ${awaySql(me)}) OR ${ownWorkSql(interactions.id, me)})`,
      // 0037: a lead's open assignment offers the call to its target only — and, once she accepted, nobody else while
      // her browser is joining (an accepted broadcast offer stays visible to the others; an assigned one never was).
      sql`NOT ${assignedElsewhereSql(interactions.id, me)}`,
      sql`(${open} IS NULL AND NOT ${reservedSql(me)}
          AND NOT EXISTS (SELECT 1 FROM call_events e WHERE e.interaction_id = ${interactions.id} AND e.type = 'offer.declined'
            AND e.payload->>'userId' = ${me} AND e.recorded_at > clock_timestamp() - ${DECLINE_EXCLUSION_SECONDS} * interval '1 second')
        OR EXISTS (SELECT 1 FROM transfers t WHERE t.id = ${open}
          AND ((t.state IN ('offered', 'accepted') AND t.target_user_id = ${me}) OR (t.return_state IN ('offered', 'accepted') AND t.from_user_id = ${me}))))`))
    // Stage 5c review: a colleague's consult ask first — a caller is on hold for it, and its 20 s run only once it is the card shown.
    .orderBy(sql`${consultForMeSql(interactions.id, me)} DESC`, sql`COALESCE(${visit("priority")}, 0) DESC`, sql`COALESCE(${visit("ordering")}, ${interactions.startedAt})`, interactions.id).limit(20);
  return rows.map(({ callerE164, fennec, ...offer }) => ({ ...offer, callerNumber: callerE164 ? displayCallerNumber(callerE164) : null,
    contact: offerContact(fennec) }));
}

/**
 * Plan 02 P1: the console may read a call's caller history while the call is
 * offered to this user, or while they hold a live agent leg on it — never
 * otherwise, and never for another tenant's call.
 */
export async function offeredOrOwnCall(tenantId: string, userId: string, interactionId: string): Promise<boolean> {
  if ((await listOffers(tenantId, userId)).some(o => o.interactionId === interactionId)) return true;
  const [row] = await db.execute<{ yes: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id
    JOIN interactions i ON i.id = l.interaction_id WHERE l.interaction_id = ${interactionId} AND l.role = 'agent' AND l.state <> 'ended'
      AND s.user_id = ${userId} AND i.tenant_id = ${tenantId} AND i.state = 'live')
    -- Plan 03 P1: the outbound call this user dialled, while her browser is still joining it — no leg of hers yet, from
    -- the session that dialled. Once she has had a leg, the clause above decides alone: transferred away, hung up or
    -- reloaded out of it, the call is no longer hers to read (review 3a M6).
    OR EXISTS (SELECT 1 FROM outbound_attempts a JOIN agent_sessions s ON s.id = a.agent_session_id JOIN interactions i ON i.id = a.interaction_id
      WHERE a.interaction_id = ${interactionId} AND s.user_id = ${userId} AND s.state = 'active' AND a.ended_at IS NULL
        AND i.tenant_id = ${tenantId} AND i.state = 'live'
        AND NOT EXISTS (SELECT 1 FROM legs l2 JOIN agent_sessions s2 ON s2.id = l2.agent_session_id
          WHERE l2.interaction_id = a.interaction_id AND l2.role = 'agent' AND s2.user_id = ${userId})) AS yes`);
  return row?.yes === true;
}

/** The dialled number's label and greeting line, from the committed plan (00 §5 offer card). */
export function numberOf(interactionId: unknown) {
  const number = (column: "label" | "greeting") => sql<string | null>`(SELECT n.${sql.raw(column)} FROM call_events e
    JOIN numbers n ON n.id = e.payload->>'numberId' WHERE e.interaction_id = ${interactionId} AND e.type = 'inbound.plan_committed' LIMIT 1)`;
  return { numberLabel: number("label"), greeting: number("greeting") };
}

/**
 * TX-4's alerting point: the target's console has just been handed the
 * ringing card for a direct transfer. Like the heartbeat, a timing fact the
 * read path records directly; it changes no authority. It only ever moves
 * forward once, and never after the setup timer ran out (the sweep owns that
 * failure, holding the row lock while it decides).
 */
export async function noteTransferAlerting(userId: string, interactionIds: string[]): Promise<void> {
  if (!interactionIds.length) return;
  await db.execute(sql`UPDATE transfers SET alerted_at = clock_timestamp()
    WHERE interaction_id IN (${sql.join(interactionIds.map(id => sql`${id}`), sql`, `)}) AND target_user_id = ${userId}
      AND state = 'offered' AND alerted_at IS NULL AND initiated_at + ${TRANSFER_SETUP_SECONDS} * interval '1 second' > clock_timestamp()`);
}

/** 0037: this user's current session is Away (missed calls). */
export const awaySql = (userId: unknown) => sql`EXISTS (SELECT 1 FROM agent_sessions aw WHERE aw.user_id = ${userId}
  AND aw.state = 'active' AND aw.away_since IS NOT NULL)`;

/** Away (missed calls) on this console session, for the console's banner and its "I'm back" key. */
export type AgentAway = { reason: "missed-offers"; since: string; misses: number };
export async function agentAway(agentSessionId: string): Promise<AgentAway | null> {
  const [row] = await db.execute<{ since: Date; misses: number }>(sql`SELECT away_since AS since, consecutive_misses AS misses
    FROM agent_sessions WHERE id = ${agentSessionId} AND state = 'active' AND away_since IS NOT NULL`);
  return row ? { reason: "missed-offers", since: new Date(row.since).toISOString(), misses: Number(row.misses) } : null;
}

/**
 * Plan 04 Phase 1's delivery point: this session's console was just handed a lead's assignment (its offers poll
 * returned it), as `noteTransferAlerting` records a transfer's. A timing fact the read path records directly; it
 * changes no authority. Once, and never after the undelivered deadline (the sweep owns that lapse).
 */
export async function noteAssignmentDelivery(agentSessionId: string, interactionIds: string[]): Promise<void> {
  if (!interactionIds.length) return;
  await db.execute(sql`UPDATE offer_assignments SET delivered_at = clock_timestamp()
    WHERE interaction_id IN (${sql.join(interactionIds.map(id => sql`${id}`), sql`, `)}) AND target_session_id = ${agentSessionId}
      AND state = 'offered' AND delivered_at IS NULL AND created_at + ${ASSIGN_UNDELIVERED_SECONDS} * interval '1 second' > clock_timestamp()`);
}

/** 0037: a lead's assignment of this call to someone else holds it — open, or accepted with her join still to come. */
export const assignedElsewhereSql = (interactionId: unknown, userId: unknown) => sql`EXISTS (SELECT 1 FROM offer_assignments oa
  WHERE oa.interaction_id = ${interactionId} AND oa.target_user_id IS DISTINCT FROM ${userId}
    AND (oa.state = 'offered' OR (oa.state = 'accepted' AND EXISTS (SELECT 1 FROM join_tokens jt JOIN agent_sessions js ON js.id = jt.agent_session_id
      WHERE jt.interaction_id = oa.interaction_id AND js.user_id = oa.target_user_id AND jt.used_at IS NULL AND jt.expires_at > clock_timestamp()))))`;
