import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { admissions, interactions, legs, mediaSessions } from "@/lib/db/schema/engine";
import { operations } from "@/lib/db/schema/executor";
import { holdSpans } from "@/lib/db/schema/hold-transfer";
import { agentSessions } from "@/lib/db/schema/scope";
import { decide, type Decision } from "./decide";
import type { EngineLease } from "./lease";
import { tickItem } from "./tick-item";
import { holdAskedOn, holdCommand, queueTermination, requeueLostCaller } from "./reattach";
import { HOLD_CAP_SECONDS } from "./hold-spans";
import { voicemailRedirectInFlight } from "./voicemail";
import { getDriver } from "@/lib/driver";
import { ringingOutbound } from "./outbound";
import { cancelConsultForHoldCap, consultOpen } from "./consult";
import { recheckSupervisions } from "./supervise";

export { HOLD_CAP_SECONDS };

/**
 * One convergent, fenced `member.hold` command. Idempotent against the last hold decision. `held` in the reply is
 * what the engine has DECIDED; confirmation arrives as `member.held`, or on Telnyx a participant read back.
 */
export type HoldResult = { status: "ok"; held: boolean } | { status: "refused"; reason: "stale_session" | "not_your_call" | "call_ended" | "hold_unsupported" | "not_connected" | "consult_open" };

export async function currentSession(d: Decision, args: { userId: string; agentSessionId: string; generation: number }) {
  const [session] = await d.tx.select().from(agentSessions).where(eq(agentSessions.id, args.agentSessionId)).for("update");
  if (!session || session.userId !== args.userId || session.state !== "active" || session.generation !== args.generation) return null;
  return session;
}

export async function liveCustomer(d: Decision, interactionId: string) {
  const [row] = await d.tx.select({ leg: legs, admission: admissions, room: mediaSessions }).from(admissions)
    .innerJoin(legs, eq(legs.id, admissions.legId)).innerJoin(mediaSessions, eq(mediaSessions.id, admissions.mediaSessionId))
    .where(and(eq(admissions.interactionId, interactionId), eq(admissions.role, "customer"), eq(admissions.state, "admitted"),
      eq(mediaSessions.kind, "main-customer"), eq(mediaSessions.state, "open"), sql`${legs.state} <> 'ended'`)).limit(1);
  return row;
}

export async function myAdmission(d: Decision, interactionId: string, agentSessionId: string, routingGeneration: number) {
  const [row] = await d.tx.select({ admission: admissions, leg: legs }).from(admissions).innerJoin(legs, eq(legs.id, admissions.legId))
    .where(and(eq(admissions.interactionId, interactionId), eq(admissions.role, "agent"), eq(admissions.state, "admitted"),
      eq(admissions.routingGeneration, routingGeneration), eq(legs.agentSessionId, agentSessionId))).for("update");
  return row;
}

export async function holdDecided(d: Decision, interactionId: string): Promise<boolean> {
  const [latest] = await d.tx.select({ kind: operations.kind }).from(operations).where(and(eq(operations.interactionId, interactionId),
    inArray(operations.kind, ["hold-customer", "unhold-customer"]))).orderBy(desc(operations.createdAt), desc(operations.id)).limit(1);
  return latest?.kind === "hold-customer";
}

export async function holdCall(owner: EngineLease, args: { userId: string; agentSessionId: string; generation: number; interactionId: string; hold: boolean }): Promise<HoldResult> {
  // A driver that cannot hold refuses before anything is decided: no command, no span, so the agent is never told a
  // caller is held who can still hear them.
  if (!getDriver().holdsMembers) return { status: "refused", reason: "hold_unsupported" };
  return decide(owner, async d => {
    const session = await currentSession(d, args);
    if (!session) return { status: "refused", reason: "stale_session" } as const;
    const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, args.interactionId)).for("update");
    if (!interaction || interaction.tenantId !== session.tenantId) return { status: "refused", reason: "not_your_call" } as const;
    if (interaction.state !== "live") return { status: "refused", reason: "call_ended" } as const;
    const mine = await myAdmission(d, interaction.id, session.id, interaction.routingGeneration);
    if (!mine) return { status: "refused", reason: "not_your_call" } as const;
    if (await ringingOutbound(d, interaction.id)) return { status: "refused", reason: "not_connected" } as const;
    // A consult holds the caller itself, and Back to caller / Three-way unhold; a three-way has no Hold.
    if (await consultOpen(d, interaction.id)) return { status: "refused", reason: "consult_open" } as const;
    const customer = await liveCustomer(d, interaction.id);
    if (!customer) return { status: "refused", reason: "call_ended" } as const;
    // Unless that decision's operation failed or was superseded: an unhold that never took leaves the caller held, so
    // pressing Resume again must ask again.
    const [latest] = await d.tx.select({ id: operations.id, kind: operations.kind, state: operations.state }).from(operations).where(and(eq(operations.interactionId, interaction.id),
      inArray(operations.kind, ["hold-customer", "unhold-customer"]))).orderBy(desc(operations.createdAt), desc(operations.id)).limit(1);
    const scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
    if (((latest?.kind === "hold-customer") === args.hold) && (!latest || !["failed", "cancelled"].includes(latest.state))) {
      // Hold on a re-attach or transfer hold still standing: the agent's join not applied yet, so nothing has asked to lift
      // it, is hers now: her join must not lift it (`onAgentJoined`). Nothing is sent.
      if (latest && args.hold && !(await holdAskedOn(d, interaction.id, latest.id, mine.admission.id)))
        await d.event("hold.adopted", { operationId: latest.id, admissionId: mine.admission.id, agentSessionId: session.id, legId: customer.leg.id }, scope);
      return { status: "ok", held: args.hold } as const;
    }
    await holdCommand(d, scope, customer.leg.id, customer.room.id, args.hold, null, "agent", session.id, args.hold ? mine.admission.id : null);
    return { status: "ok", held: args.hold } as const;
  });
}

/**
 * Whatever put the caller on hold. A held caller with no agent on the call is bounded by max wait instead; the cap
 * takes a call from an agent.
 */
const cappableSql = sql`s.closed_at IS NULL
  AND s.requested_at + ${HOLD_CAP_SECONDS} * interval '1 second' <= clock_timestamp()
  AND EXISTS (SELECT 1 FROM admissions a JOIN interactions ai ON ai.id = a.interaction_id WHERE a.interaction_id = s.interaction_id
    AND a.role = 'agent' AND a.state = 'admitted' AND a.routing_generation = ai.routing_generation)
  AND NOT EXISTS (SELECT 1 FROM operations o WHERE o.id = s.unhold_operation_id AND o.state IN ('planned', 'in_flight', 'effected'))
  AND NOT EXISTS (SELECT 1 FROM call_events e WHERE e.interaction_id = s.interaction_id AND e.type = 'hold.capped' AND e.payload->>'spanId' = s.id)`;

export async function sweepHoldCaps(owner: EngineLease): Promise<void> {
  const due = await db.execute<{ id: string }>(sql`SELECT s.id FROM hold_spans s JOIN interactions i ON i.id = s.interaction_id
    WHERE i.state = 'live' AND ${cappableSql} ORDER BY s.requested_at LIMIT 50`);
  for (const row of due) await tickItem(owner, "hold-cap", row.id, () => decide(owner, d => capHold(d, row.id)));
}

/**
 * The agent's admission is withdrawn and their leg ended, so neither a re-attach nor their Hang up reaches the caller
 * again. The caller goes back in the queue, still held, and max wait runs: the next agent to answer unholds them.
 */
export async function capHold(d: Decision, spanId: string): Promise<void> {
  const { tx } = d;
  const [span] = await tx.select().from(holdSpans).where(eq(holdSpans.id, spanId)).for("update");
  if (!span) return;
  const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, span.interactionId)).for("update");
  if (interaction?.state !== "live") return;
  const [still] = await tx.execute(sql`SELECT 1 FROM hold_spans s WHERE s.id = ${spanId} AND ${cappableSql}`);
  if (!still || await voicemailRedirectInFlight(tx, interaction.id)) return;
  const customer = await liveCustomer(d, interaction.id);
  if (!customer) return;
  const scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
  await cancelConsultForHoldCap(d, scope);
  const agents = await tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` })
    .where(and(eq(admissions.interactionId, interaction.id), eq(admissions.role, "agent"), eq(admissions.state, "admitted")))
    .returning({ legId: admissions.legId });
  const terminations = [];
  for (const a of agents) if (a.legId) terminations.push({ legId: a.legId, ...(await queueTermination(d, scope, a.legId)) });
  await d.event("hold.capped", { spanId, legId: span.legId, holdCapSeconds: HOLD_CAP_SECONDS, requestedAt: span.requestedAt.toISOString(),
    requestedBySessionId: span.requestedBySessionId, agentLegIds: terminations.map(t => t.legId), terminations, reason: "hold_cap_reached" }, scope);
  await requeueLostCaller(d, scope, null, "hold-cap");
  await recheckSupervisions(d, interaction.id, "hold.capped");
}

/** `hangUp` asks: did the hold cap take this session's call away? Its Hang up must not end the caller's call. */
export async function holdCappedAway(d: Decision, legIds: string[]): Promise<boolean> {
  if (!legIds.length) return false;
  const [row] = await d.tx.execute(sql`SELECT 1 FROM call_events e, jsonb_array_elements_text(e.payload->'agentLegIds') AS l(id)
    WHERE e.type = 'hold.capped' AND l.id IN (${sql.join(legIds.map(id => sql`${id}`), sql`, `)}) LIMIT 1`);
  return !!row;
}
