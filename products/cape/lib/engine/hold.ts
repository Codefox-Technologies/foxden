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
 * The agent's Hold / Resume (`00` §5 M1 softphone; `03` §1.5).
 *
 * An engine decision that becomes one `member.hold` command — the same
 * convergent, fenced participant hold the re-attach path already issues
 * (SP-4), dispatched by `dispatchHolds` and reconciled by the `member.hold`
 * entry in `RECONCILERS`. The caller hears Twilio's hold music, or on Telnyx
 * ours (`lib/driver/telnyx/hold-audio.ts`). The request
 * is idempotent against the last hold decision on the call: Hold on a held
 * caller, or Resume on one who is not held, commits nothing.
 *
 * `held` in the reply is the state the engine has DECIDED, not one the
 * provider has confirmed: confirmation arrives as `member.held` (on Telnyx, a
 * participant read back after the update, `onHoldRead`) and is what confirms
 * the hold span (`hold-spans.ts`).
 */
export type HoldResult = { status: "ok"; held: boolean } | { status: "refused"; reason: "stale_session" | "not_your_call" | "call_ended" | "hold_unsupported" | "not_connected" | "consult_open" };

export async function currentSession(d: Decision, args: { userId: string; agentSessionId: string; generation: number }) {
  const [session] = await d.tx.select().from(agentSessions).where(eq(agentSessions.id, args.agentSessionId)).for("update");
  if (!session || session.userId !== args.userId || session.state !== "active" || session.generation !== args.generation) return null;
  return session;
}

/** The live customer of an interaction's open main room, if any. */
export async function liveCustomer(d: Decision, interactionId: string) {
  const [row] = await d.tx.select({ leg: legs, admission: admissions, room: mediaSessions }).from(admissions)
    .innerJoin(legs, eq(legs.id, admissions.legId)).innerJoin(mediaSessions, eq(mediaSessions.id, admissions.mediaSessionId))
    .where(and(eq(admissions.interactionId, interactionId), eq(admissions.role, "customer"), eq(admissions.state, "admitted"),
      eq(mediaSessions.kind, "main-customer"), eq(mediaSessions.state, "open"), sql`${legs.state} <> 'ended'`)).limit(1);
  return row;
}

/** This session's admitted agent member of the call, at the current routing generation. */
export async function myAdmission(d: Decision, interactionId: string, agentSessionId: string, routingGeneration: number) {
  const [row] = await d.tx.select({ admission: admissions, leg: legs }).from(admissions).innerJoin(legs, eq(legs.id, admissions.legId))
    .where(and(eq(admissions.interactionId, interactionId), eq(admissions.role, "agent"), eq(admissions.state, "admitted"),
      eq(admissions.routingGeneration, routingGeneration), eq(legs.agentSessionId, agentSessionId))).for("update");
  return row;
}

/** The last hold decision on the call: true = held (or being held). */
export async function holdDecided(d: Decision, interactionId: string): Promise<boolean> {
  const [latest] = await d.tx.select({ kind: operations.kind }).from(operations).where(and(eq(operations.interactionId, interactionId),
    inArray(operations.kind, ["hold-customer", "unhold-customer"]))).orderBy(desc(operations.createdAt), desc(operations.id)).limit(1);
  return latest?.kind === "hold-customer";
}

export async function holdCall(owner: EngineLease, args: { userId: string; agentSessionId: string; generation: number; interactionId: string; hold: boolean }): Promise<HoldResult> {
  // Review E0 A1: a driver that cannot hold refuses before anything is decided —
  // no command, no span — so the agent is never told a caller is held who can still hear them.
  if (!getDriver().holdsMembers) return { status: "refused", reason: "hold_unsupported" };
  return decide(owner, async d => {
    const session = await currentSession(d, args);
    if (!session) return { status: "refused", reason: "stale_session" } as const;
    const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, args.interactionId)).for("update");
    if (!interaction || interaction.tenantId !== session.tenantId) return { status: "refused", reason: "not_your_call" } as const;
    if (interaction.state !== "live") return { status: "refused", reason: "call_ended" } as const;
    const mine = await myAdmission(d, interaction.id, session.id, interaction.routingGeneration);
    if (!mine) return { status: "refused", reason: "not_your_call" } as const;
    // Plan 03 P1: an outbound call still ringing has nobody to hold yet.
    if (await ringingOutbound(d, interaction.id)) return { status: "refused", reason: "not_connected" } as const;
    // Stage 5c: a consult holds the caller itself, and Back to caller / Three-way unhold; a three-way has no Hold.
    if (await consultOpen(d, interaction.id)) return { status: "refused", reason: "consult_open" } as const;
    const customer = await liveCustomer(d, interaction.id);
    if (!customer) return { status: "refused", reason: "call_ended" } as const;
    // Idempotent against the last decision — unless that decision's operation
    // FAILED (or was superseded): review E3 B2, where an unhold that never took
    // left the caller held and Resume answering "not held" without sending
    // anything. Pressing it again now asks again.
    const [latest] = await d.tx.select({ id: operations.id, kind: operations.kind, state: operations.state }).from(operations).where(and(eq(operations.interactionId, interaction.id),
      inArray(operations.kind, ["hold-customer", "unhold-customer"]))).orderBy(desc(operations.createdAt), desc(operations.id)).limit(1);
    const scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
    if (((latest?.kind === "hold-customer") === args.hold) && (!latest || !["failed", "cancelled"].includes(latest.state))) {
      // Reliability A: Hold on a re-attach or transfer hold still standing — the agent's join not applied yet, so
      // nothing has asked to lift it — is hers now: her join must not lift it (`onAgentJoined`). Nothing is sent.
      if (latest && args.hold && !(await holdAskedOn(d, interaction.id, latest.id, mine.admission.id)))
        await d.event("hold.adopted", { operationId: latest.id, admissionId: mine.admission.id, agentSessionId: session.id, legId: customer.leg.id }, scope);
      return { status: "ok", held: args.hold } as const;
    }
    await holdCommand(d, scope, customer.leg.id, customer.room.id, args.hold, null, "agent", session.id, args.hold ? mine.admission.id : null);
    return { status: "ok", held: args.hold } as const;
  });
}

// ---------------------------------------------------------------- the hold cap

/**
 * An open hold past the cap, whose resume is not under way or done, on a call an agent is admitted to — whatever
 * put the caller on hold (agent, re-attach, transfer: orchestrator ruling review 1b I4). A held caller with
 * no agent on the call is on the re-attach or queue rails, which max wait bounds; the cap takes a call from an agent.
 */
const cappableSql = sql`s.closed_at IS NULL
  AND s.requested_at + ${HOLD_CAP_SECONDS} * interval '1 second' <= clock_timestamp()
  AND EXISTS (SELECT 1 FROM admissions a JOIN interactions ai ON ai.id = a.interaction_id WHERE a.interaction_id = s.interaction_id
    AND a.role = 'agent' AND a.state = 'admitted' AND a.routing_generation = ai.routing_generation)
  AND NOT EXISTS (SELECT 1 FROM operations o WHERE o.id = s.unhold_operation_id AND o.state IN ('planned', 'in_flight', 'effected'))
  AND NOT EXISTS (SELECT 1 FROM call_events e WHERE e.interaction_id = s.interaction_id AND e.type = 'hold.capped' AND e.payload->>'spanId' = s.id)`;

/** The engine tick's hold-cap pass (founder ruling every cause), beside the max-wait sweep. */
export async function sweepHoldCaps(owner: EngineLease): Promise<void> {
  const due = await db.execute<{ id: string }>(sql`SELECT s.id FROM hold_spans s JOIN interactions i ON i.id = s.interaction_id
    WHERE i.state = 'live' AND ${cappableSql} ORDER BY s.requested_at LIMIT 50`);
  for (const row of due) await tickItem(owner, "hold-cap", row.id, () => decide(owner, d => capHold(d, row.id)));
}

/**
 * A caller has been on hold for `HOLD_CAP_SECONDS` while with an agent: the call is
 * taken from the agent exactly as a blind transfer takes it from its sender —
 * their admission withdrawn and their leg's termination queued, so their
 * console goes to wrap-up (it is told why: `callDetail`'s `takenAway`) and
 * neither a re-attach nor their Hang up reaches the caller again — and the
 * caller goes back in the queue, still held, on the max-wait rails
 * (`requeueLostCaller`): the next agent to answer unholds them, and if nobody
 * does, max wait redirects them to voicemail. `hold.capped` says why.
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
  // Stage 5c: an open consult ends with the call it was on; every agent on it is taken below.
  await cancelConsultForHoldCap(d, scope);
  const agents = await tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` })
    .where(and(eq(admissions.interactionId, interaction.id), eq(admissions.role, "agent"), eq(admissions.state, "admitted")))
    .returning({ legId: admissions.legId });
  const terminations = [];
  for (const a of agents) if (a.legId) terminations.push({ legId: a.legId, ...(await queueTermination(d, scope, a.legId)) });
  await d.event("hold.capped", { spanId, legId: span.legId, holdCapSeconds: HOLD_CAP_SECONDS, requestedAt: span.requestedAt.toISOString(),
    requestedBySessionId: span.requestedBySessionId, agentLegIds: terminations.map(t => t.legId), terminations, reason: "hold_cap_reached" }, scope);
  await requeueLostCaller(d, scope, null, "hold-cap");
  // Stage 5e: the scope recheck in this decision — the agents are gone, so a whisper to one drops to listen.
  await recheckSupervisions(d, interaction.id, "hold.capped");
}

/** `hangUp` asks: did the hold cap take this session's call away? Its Hang up must not end the caller's call. */
export async function holdCappedAway(d: Decision, legIds: string[]): Promise<boolean> {
  if (!legIds.length) return false;
  const [row] = await d.tx.execute(sql`SELECT 1 FROM call_events e, jsonb_array_elements_text(e.payload->'agentLegIds') AS l(id)
    WHERE e.type = 'hold.capped' AND l.id IN (${sql.join(legIds.map(id => sql`${id}`), sql`, `)}) LIMIT 1`);
  return !!row;
}
