import { and, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { admissions, interactions, joinTokens, legs, resources } from "@/lib/db/schema/engine";
import { commands, operations, type ResourceExpectation } from "@/lib/db/schema/executor";
import { adapterBindings } from "@/lib/db/schema/observations";
import { tenants } from "@/lib/db/schema/scope";
import { monitorSessions, supervisions, type SupervisionEndReason, type SupervisionMode } from "@/lib/db/schema/supervision";
import { logAccess, type RequestMeta } from "@/lib/admin/access-log";
import { canLead } from "@/lib/auth/roles";
import { getDriver, renderer } from "@/lib/driver";
import type { ParticipantRead, ProviderReads, VoiceDriver } from "@/lib/driver/types";
import { lockExecutorLease, type ExecutorLease } from "@/lib/executor/lease";
import { driverConfig } from "@/lib/driver/config";
import { DEFAULT_MAX_LEG_SECONDS } from "@/lib/driver/conference";
import { disposeInstructionReceipt } from "@/lib/inbox/persist";
import { newId } from "@/lib/ids";
import { canMonitor } from "@/lib/lead/scope";
import { mintJoinToken } from "@/lib/tokens/join";
import { decide, type Decision } from "./decide";
import { liveCustomer } from "./hold";
import type { EngineLease } from "./lease";
import { JOIN_ALLOWANCE_MS, RESPONSE_ALLOWANCE_MS } from "./plan/inbound";
import { buildSupervisorPlan, type SupervisorDocumentPlan } from "./plan/supervisor";
import { queueTermination, retireExpiredTerminations } from "./reattach";
import { tickItem } from "./tick-item";
import { agentStateSql } from "./transfer";
import { availabilityOn, type SupervisionAvailability } from "./supervision-rules";

export { configureSupervision, memberSetMatches, supervisionSwitches, type SupervisionAvailability } from "./supervision-rules";
/** What a mode can do on this instance's driver (or the one given): yes, unproven (the test seam aside), or unsupported. */
export const supervisionAvailability = (mode: Mode, driver: Pick<VoiceDriver, "supervises"> = getDriver()): SupervisionAvailability => availabilityOn(mode, driver);
/**
 * All three modes as THIS process sees them. Only the engine applies the harness's seam (the web runs as production,
 * where it is refused), so the web's board and strip are handed the engine's answer (`superviseAvailability`, the RPC)
 * and fall back to this — evidence only, never more than the engine would say — when it has none (5d review I4's rule).
 */
export const supervisionModes = (): Record<Mode, SupervisionAvailability> =>
  ({ listen: supervisionAvailability("listen"), whisper: supervisionAvailability("whisper"), barge: supervisionAvailability("barge") });

/**
 * Listen, whisper, barge (plan 04 Phase 4, stage 5e; `05` v3 SV-1 … SV-4; `02` TX-10, CV-3; `03` §2.6; founder decision
 * D3). A team lead monitors one call at a time from Team:
 *
 *  - **The join.** `startSupervision` claims a monitor session (`mon_`, a generation, one active per lead) and mints a
 *    join token to it. The lead's browser logs in with a `monitor` credential and places its own WebRTC call carrying
 *    the token, through the same parked-call `agent-join` route an agent's does; `planSupervisorJoin` (called from
 *    `planAgentJoin` for a monitor token) admits a leg of role `supervisor` and answers it with a MUTED join to the
 *    caller's room — listen (`memberPolicy("supervisor")`). A lead who is Available or on a call in the console is
 *    refused (`lead_busy`).
 *  - **Modes** are participant updates (`member.set`, convergent, proven by reading the participant back: `muted`,
 *    `coaching`, `coaching_call_sid` [T3]): whisper `Muted=false, Coaching=true, CallSidToCoach=<agent>`; barge
 *    `Muted=false, Coaching=false`; back to listen `Muted=true, Coaching=false` (preemptive: the safe direction). A mode
 *    asked before the join is applied right after it. One whisperer or barger per call, any number of listeners; barge
 *    is refused with three parties already on (TX-10: a barger counts), and a three-way drops a barger to listen.
 *  - **The agent is told** (D3) — whisper and barge always; listen unless the client's policy is silent listening (an
 *    admin's written confirmation, 0050). The agent's status read carries the notice; its first delivery stamps
 *    `agent_notified_at`. Audio is never gated on it.
 *  - **The scope recheck** (`recheckSupervisions`): `canMonitor` re-runs IN THE SAME DECISION as every transfer, consult
 *    step, hand-over, external transfer, hold cap, recording pause and the lead's deactivation. A failure ends the
 *    supervision (`scope_recheck`) and terminates the lead's leg; an external-anchored transfer ends monitoring; the
 *    coached agent leaving drops a whisper to listen (the lead is told).
 *  - **A sensitive-details recording pause ends monitoring** (decided here, stated in PRODUCT.md): the pause stops the
 *    recording, not the live audio, and a lead on a silent-listen client could hear card or ID details the agent did not
 *    know anyone else could hear. Suspending the lead's audio would need a hold of the lead's leg, which is no
 *    isolation until stage 5c's hold-isolation real call proves it; ending the lead's leg is proven today. So the pause
 *    decision ends every supervision on the call (`sensitive_pause`), and none can start while a pause is open.
 *  - Every start, mode change and end writes an access-log row in its own decision (`supervision.start|mode|end`).
 *
 * Shipped refused on Telnyx: every mode is `"unknown"` until its hear-matrix (the harness's `supervise` real call)
 * proves it; Twilio is `"no"` (ruling 18). A test-only seam turns them on for the integration suite and the harness.
 */

/**
 * How long the lead's browser has to join the call once she presses Listen: a bound on one WebRTC join (its join token
 * itself lives 25 s, `JOIN_TOKEN_TTL_SECONDS`), not an operator's choice.
 */
export const SUPERVISION_JOIN_SECONDS = 40;
/** The `member.set` command's own deadline (as a hold's). */
export const MEMBER_SET_EFFECT_SECONDS = 30;
/** The lead's strip keeps an ended supervision this long, to say why it ended. */
export const SUPERVISION_VIEW_SECONDS = 60;
/** TX-10: the customer plus two. Listeners and whisperers are not parties; a barger is. The spec's rule, not a setting. */
export const PARTY_CAP = 3;

type Mode = SupervisionMode;
type Scope = { tenantId: string; clientId: string; interactionId: string };
type Supervision = typeof supervisions.$inferSelect;
type Command = typeof commands.$inferSelect;
export type SuperviseRefusal = "not_lead" | "lead_busy" | "mode_unproven" | "mode_unsupported" | "mode_taken" | "party_cap" | "not_on_call"
  | "call_ended" | "scope" | "recording_paused" | "already_monitoring" | "no_agent" | "not_found" | "ended";
export type StartResult = { status: "started"; supervisionId: string; monitorSessionId: string; generation: number; joinToken: string;
  joinTokenId: string; expiresAt: string; interactionId: string } | { status: "refused"; reason: SuperviseRefusal };
export type ModeResult = { status: "ok"; mode: Mode } | { status: "refused"; reason: SuperviseRefusal };
export type EndResult = { status: "ended" } | { status: "refused"; reason: "not_found" };
type Meta = RequestMeta;

/** A start or a mode needs its own mode and the listen join it begins with. */
function modeRefusal(mode: Mode): SuperviseRefusal | null {
  for (const m of mode === "listen" ? ["listen"] as const : ["listen", mode] as const) {
    const a = supervisionAvailability(m);
    if (a !== "yes") return a === "unsupported" ? "mode_unsupported" : "mode_unproven";
  }
  return null;
}

// ---------------------------------------------------------------- what the room holds

const refused = (reason: SuperviseRefusal) => ({ status: "refused", reason }) as const;
const scopeOf = (s: { tenantId: string; clientId: string; interactionId: string }): Scope => ({ tenantId: s.tenantId, clientId: s.clientId, interactionId: s.interactionId });

/** The admitted agents of a call, oldest first, with their users. */
async function agentsOnCall(q: Pick<Decision["tx"], "execute">, interactionId: string) {
  return q.execute<{ leg_id: string; user_id: string; name: string; started_at: Date }>(sql`SELECT l.id AS leg_id, s.user_id,
      COALESCE(NULLIF(u.name, ''), u.email) AS name, l.started_at
    FROM admissions a JOIN legs l ON l.id = a.leg_id JOIN agent_sessions s ON s.id = l.agent_session_id JOIN users u ON u.id = s.user_id
    WHERE a.interaction_id = ${interactionId} AND a.role = 'agent' AND a.state = 'admitted' AND l.state <> 'ended'
    ORDER BY l.started_at, l.id`);
}
/**
 * Review M8: the supervisions of a call that hold `mode` — asked, or PROVEN by the provider (a step back not yet read
 * back still holds it), or an ended one whose lead is still in the room at it (her end's mute not yet proven).
 */
const holdingSql = (interactionId: string, modes: Mode[], except: string | null) => {
  const list = sql.join(modes.map(m => sql`${m}`), sql`, `);
  return sql`SELECT count(*) FROM supervisions s LEFT JOIN legs sl ON sl.id = s.leg_id WHERE s.interaction_id = ${interactionId}
    AND s.id IS DISTINCT FROM ${except} AND ((s.ended_at IS NULL AND (s.mode IN (${list}) OR s.applied_mode IN (${list})))
      OR (s.ended_at IS NOT NULL AND s.joined_at IS NOT NULL AND sl.state <> 'ended' AND s.applied_mode IN (${list}))
      -- Re-review N2: a whisper or barge of hers still in flight may yet land.
      OR (sl.state <> 'ended' AND EXISTS (SELECT 1 FROM commands c WHERE c.desired_effect->>'kind' = 'member.set' AND c.desired_effect->>'legId' = s.leg_id
        AND c.desired_effect->>'mode' IN (${list}) AND (c.state IN ('pending', 'submitted', 'uncertain', 'unresolved') OR ${readFailedRecently}))))`;
};
/** TX-10's count: the customer, the agents, an outside party, and a barging lead (`except` a supervision being changed). */
async function partiesOn(q: Pick<Decision["tx"], "execute">, interactionId: string, except: string | null = null): Promise<number> {
  const [row] = await q.execute<{ n: number }>(sql`SELECT (
      (SELECT count(*) FROM admissions a JOIN legs l ON l.id = a.leg_id WHERE a.interaction_id = ${interactionId} AND a.state = 'admitted'
        AND a.role IN ('customer', 'agent', 'external') AND l.state <> 'ended')
      + (${holdingSql(interactionId, ["barge"], except)}))::int AS n`);
  return row.n;
}
/** `03` §2.6: the call's one whisperer or barger — another supervision coaching or barging, asked or proven (review M8). */
async function coachTaken(q: Pick<Decision["tx"], "execute">, interactionId: string, except: string | null = null): Promise<boolean> {
  const [row] = await q.execute<{ n: number }>(sql`SELECT (${holdingSql(interactionId, ["whisper", "barge"], except)})::int AS n`);
  return row.n > 0;
}
const AUDIBLE: Record<Mode, number> = { listen: 0, whisper: 1, barge: 2 };
/** The mode changes of a lead's leg in the given states (`except` one command), oldest first. */
async function memberSetsOf(d: Decision, legId: string, states: string[], except: string | null = null) {
  return d.tx.execute<{ id: string; mode: Mode; state: string }>(sql`SELECT id, desired_effect->>'mode' AS mode, state FROM commands
    WHERE desired_effect->>'kind' = 'member.set' AND desired_effect->>'legId' = ${legId} AND id IS DISTINCT FROM ${except}
      AND state IN (${sql.join(states.map(x => sql`${x}`), sql`, `)}) ORDER BY decision_seq, decision_ordinal`);
}
const SENT = ["submitted", "uncertain", "unresolved"];
/**
 * Third review M-1: a mode change the participant read failed (`participant_read_disagrees`, re-review N3) may still
 * land. For this long after, its lead stays on the fast read cadence and the change still holds the call's coaching
 * place, so no other lead coaches beside a barge that lands late. (On `commands c`.)
 */
export const READ_FAILED_HOLD_SECONDS = 60;
const readFailedRecently = sql`(c.state = 'failed' AND c.failure_reason = 'participant_read_disagrees'
  AND c.settled_at + ${READ_FAILED_HOLD_SECONDS} * interval '1 second' > clock_timestamp())`;
/** The lead takes calls in the console now (Available, or on a call): `lead_busy`. */
async function leadBusy(q: Pick<Decision["tx"], "execute">, leadUserId: string): Promise<boolean> {
  const [state] = await q.execute<{ state: string }>(sql`SELECT ${agentStateSql(leadUserId)} AS state`);
  return state.state === "available" || state.state === "busy";
}
/** Whom a whisper coaches: the agent the lead pressed, else the call's owner, else the agent who has been on longest. */
async function coachFor(d: Decision, interactionId: string, targetUserId: string): Promise<string | null> {
  const agents = await agentsOnCall(d.tx, interactionId);
  const [i] = await d.tx.select({ owner: interactions.ownerUserId }).from(interactions).where(eq(interactions.id, interactionId));
  return (agents.find(a => a.user_id === targetUserId) ?? agents.find(a => a.user_id === i?.owner) ?? agents[0])?.leg_id ?? null;
}
async function coachStillOn(d: Decision, legId: string | null): Promise<boolean> {
  if (!legId) return false;
  const [row] = await d.tx.execute(sql`SELECT 1 FROM admissions a JOIN legs l ON l.id = a.leg_id WHERE a.leg_id = ${legId}
    AND a.role = 'agent' AND a.state = 'admitted' AND l.state <> 'ended' LIMIT 1`);
  return !!row;
}
async function pauseOpen(d: Decision, interactionId: string): Promise<boolean> {
  const [row] = await d.tx.execute(sql`SELECT 1 FROM recording_pauses WHERE interaction_id = ${interactionId} AND closed_at IS NULL LIMIT 1`);
  return !!row;
}
async function openSupervisions(d: Decision, interactionId: string): Promise<Supervision[]> {
  return d.tx.select().from(supervisions).where(and(eq(supervisions.interactionId, interactionId), isNull(supervisions.endedAt)))
    .orderBy(supervisions.startedAt).for("update");
}
/** The lead may act as a lead now (the role, the account switched on). */
async function leadUser(d: Decision, leadUserId: string) {
  const [lead] = await d.tx.select().from(users).where(eq(users.id, leadUserId)).for("share");
  return lead && !lead.deactivatedAt && canLead(lead) ? lead : null;
}

// ---------------------------------------------------------------- the decisions

export async function startSupervision(owner: EngineLease, args: { leadUserId: string; interactionId: string; mode: Mode } & Meta): Promise<StartResult> {
  // Refused before anything is decided where the line cannot do it (PRODUCT.md rule 4).
  const unavailable = modeRefusal(args.mode);
  if (unavailable) return refused(unavailable);
  return decide(owner, async d => {
    const { tx } = d;
    const lead = await leadUser(d, args.leadUserId);
    if (!lead) return refused("not_lead");
    const all = await tx.select({ id: tenants.id }).from(tenants).limit(2);
    if (all.length !== 1) throw new Error("tenant_ambiguous");
    const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, args.interactionId)).for("update");
    if (!interaction || interaction.tenantId !== all[0].id) return refused("not_found");
    if (interaction.state !== "live") return refused("call_ended");
    const check = await canMonitor(tx, lead.id, interaction);
    if (!check.ok) return refused("scope");
    // Plan 04 Phase 4: a lead who is Available or on a call in the console takes calls — she cannot also listen in.
    if (await leadBusy(tx, lead.id)) return refused("lead_busy");
    const customer = await liveCustomer(d, interaction.id);
    const agents = await agentsOnCall(tx, interaction.id);
    if (!customer || !agents.length) return refused("not_on_call");
    if (await pauseOpen(d, interaction.id)) return refused("recording_paused");
    const open = await openSupervisions(d, interaction.id);
    if (open.some(s => s.leadUserId === lead.id)) return refused("already_monitoring");
    if (args.mode !== "listen" && await coachTaken(tx, interaction.id)) return refused("mode_taken");
    if (args.mode === "barge" && await partiesOn(tx, interaction.id) >= PARTY_CAP) return refused("party_cap");
    const target = agents.find(a => a.user_id === interaction.ownerUserId) ?? agents[0];
    const coachLegId = args.mode === "whisper" ? target.leg_id : null;
    const scope = scopeOf({ ...interaction, interactionId: interaction.id });
    // One call at a time: a supervision this lead has open on another call ends here (`superseded`).
    const elsewhere = await tx.select().from(supervisions).where(and(eq(supervisions.leadUserId, lead.id), isNull(supervisions.endedAt))).for("update");
    for (const s of elsewhere) await endSupervisionIn(d, s, "superseded", `started ${interaction.id}`, args);
    const previous = await tx.select().from(monitorSessions).where(eq(monitorSessions.userId, lead.id)).for("update");
    for (const p of previous.filter(p => p.state === "active"))
      await tx.update(monitorSessions).set({ state: "ended", endedAt: sql`clock_timestamp()` }).where(eq(monitorSessions.id, p.id));
    const monitorSessionId = newId("mon"), generation = previous.reduce((max, p) => Math.max(max, p.generation), 0) + 1;
    await tx.insert(monitorSessions).values({ id: monitorSessionId, tenantId: interaction.tenantId, userId: lead.id, generation,
      userAgent: args.userAgent?.slice(0, 256) ?? null });
    const minted = await mintJoinToken({ interactionId: interaction.id, mediaSessionId: customer.room.id, tenantId: interaction.tenantId,
      agentSessionId: null, agentSessionGeneration: null, monitorSessionId, monitorSessionGeneration: generation,
      routingGeneration: interaction.routingGeneration }, tx);
    const supervisionId = newId("spv");
    await tx.insert(supervisions).values({ id: supervisionId, ...scope, leadUserId: lead.id, monitorSessionId, monitorSessionGeneration: generation,
      targetUserId: target.user_id, joinTokenId: minted.id, coachLegId, mode: args.mode });
    await d.event("supervision.started", { supervisionId, leadUserId: lead.id, mode: args.mode, targetUserId: target.user_id, monitorSessionId,
      joinTokenId: minted.id, coachLegId, notice: check.notice }, scope);
    await logAccess(tx, { userId: lead.id, action: "supervision.start", subject: `call:${interaction.id}`, meta: args,
      detail: { supervisionId, mode: args.mode, targetUserId: target.user_id } });
    return { status: "started", supervisionId, monitorSessionId, generation, joinToken: minted.token, joinTokenId: minted.id,
      expiresAt: minted.expiresAt.toISOString(), interactionId: interaction.id } as const;
  });
}

export type SupervisorJoinRefusal = "stale_session" | "account_deactivated" | "interaction_gone" | "supervision_ended" | "supervision_refused"
  | "identity_mismatch";
/**
 * The lead's browser leg reached the parked-call fetch with a MONITOR token (`planAgentJoin` has already refused an
 * unknown, spent or expired one, and a repeated fetch). Inside that same decision: every authority the token names is
 * re-checked against current state — the monitor session at its generation, the lead's account and role, the
 * supervision still open and not joined, the caller's room, the scope (`canMonitor`) and the line's listen — and only
 * then is the `supervisor` leg, its `admitted` row and its `member.join` command committed, before the document is
 * handed over (ADM-2), exactly as an agent's join. The routing generation is the call's at this moment; a later
 * transfer does not make the lead's join stale (it follows the customer, `03` §2.6).
 */
export async function planSupervisorJoin<R>(d: Decision, ctx: { inboxId: bigint; accountSid: string; callSid: string; identity: string | null;
  baseUrl: string; region?: string | null; maxLegSeconds?: number }, token: typeof joinTokens.$inferSelect,
  refuse: (reason: SupervisorJoinRefusal) => Promise<R>)
  : Promise<{ status: "planned"; commandId: string; plan: SupervisorDocumentPlan; document: "supervisor" } | R> {
  const { tx } = d;
  if (ctx.identity !== null && ctx.identity !== token.monitorSessionId) return refuse("identity_mismatch");
  const [session] = await tx.select().from(monitorSessions).where(eq(monitorSessions.id, token.monitorSessionId!)).for("update");
  if (!session || session.state !== "active" || session.generation !== token.monitorSessionGeneration || session.tenantId !== token.tenantId)
    return refuse("stale_session");
  if (!(await leadUser(d, session.userId))) return refuse("account_deactivated");
  const [sup] = await tx.select().from(supervisions).where(eq(supervisions.joinTokenId, token.id)).for("update");
  if (!sup || sup.endedAt || sup.legId || sup.monitorSessionId !== session.id) return refuse("supervision_ended");
  const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, token.interactionId)).for("update");
  const customer = interaction?.state === "live" ? await liveCustomer(d, interaction.id) : undefined;
  if (!interaction || !customer || customer.room.id !== token.mediaSessionId) return refuse("interaction_gone");
  const check = await canMonitor(tx, session.userId, interaction, session.id);
  if (!check.ok || supervisionAvailability("listen") !== "yes" || await pauseOpen(d, interaction.id)) {
    await endSupervisionIn(d, sup, !check.ok ? "scope_recheck" : await pauseOpen(d, interaction.id) ? "sensitive_pause" : "join_failed",
      !check.ok ? `${check.reason} at join` : "refused at join");
    return refuse("supervision_refused");
  }
  await tx.update(joinTokens).set({ usedAt: sql`clock_timestamp()` }).where(eq(joinTokens.id, token.id));
  const legId = newId("leg"), admissionId = newId("adm"), operationId = newId("opr"), commandId = newId("cmd");
  const routingGeneration = interaction.routingGeneration;
  const scope = scopeOf({ ...interaction, interactionId: interaction.id });
  await tx.insert(legs).values({ id: legId, interactionId: interaction.id, tenantId: interaction.tenantId, role: "supervisor", state: "ringing" });
  await tx.insert(adapterBindings).values({ id: newId("bnd"), driver: driverConfig().id, ourId: legId, ourKind: "leg",
    providerId: ctx.callSid, providerScope: ctx.accountSid });
  await tx.insert(resources).values({ id: legId, kind: "leg", conflictClass: "ordinary" });
  // Only the lead's own leg: the room's revision is the agents' (a lead's join never fences an agent's).
  const expectations = await d.revise([{ resourceId: legId, kind: "leg", observedRevision: 0, barrierSeq: 0 }]);
  await tx.insert(operations).values({ id: operationId, ...scope, kind: "admit-supervisor-leg", effectObservation: "member.joined",
    state: "planned", effectDeadline: new Date(0) });
  await tx.insert(admissions).values({ id: admissionId, mediaSessionId: customer.room.id, interactionId: interaction.id, legId, operationId,
    routingGeneration, agentSessionGeneration: null, role: "supervisor", state: "admitted", muteUntilAdmitted: "no", decidedAt: sql`clock_timestamp()` });
  const plan = buildSupervisorPlan({ interactionId: interaction.id, mediaSessionId: customer.room.id, legId, admissionId, operationId, commandId,
    routingGeneration, supervisionId: sup.id, monitorSessionGeneration: session.generation, baseUrl: ctx.baseUrl, region: ctx.region,
    maxLegSeconds: ctx.maxLegSeconds ?? DEFAULT_MAX_LEG_SECONDS });
  renderer().supervisor(plan); // OB-8: an unrenderable plan fails inside the decision, before commit
  const [clock] = await tx.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
  const deadline = new Date(new Date(clock.at).getTime() + RESPONSE_ALLOWANCE_MS);
  await tx.update(operations).set({ effectDeadline: new Date(deadline.getTime() + JOIN_ALLOWANCE_MS) }).where(eq(operations.id, operationId));
  await tx.insert(commands).values({ id: commandId, operationId, ...scope, resourceId: legId,
    affectedResources: expectations.map(r => r.resourceId), resourceExpectations: expectations,
    fenceClass: "strict-revision", leaderEpoch: d.leaderEpoch, decisionSeq: d.seq, decisionOrdinal: d.ordinal(),
    routingGeneration, agentSessionGeneration: null, campaignEpoch: null, claimId: null, reservationRefs: [],
    attemptId: null, deadlineTokenId: null, policyRef: null, dependsOn: [], deadline,
    desiredEffect: { kind: "member.join", legId, mediaSessionId: customer.room.id, admissionId, joinTokenId: token.id, planRevision: 1,
      supervisionId: sup.id, monitorSessionGeneration: session.generation },
    effectClass: "generative-guarded", conflictClass: "ordinary", priority: "normal", capabilityRefs: [], state: "pending" });
  await tx.update(supervisions).set({ legId }).where(eq(supervisions.id, sup.id));
  await d.event("supervision.join_committed", { supervisionId: sup.id, commandId, operationId, legId, joinTokenId: token.id, monitorSessionId: session.id,
    deadlineAnchor: new Date(clock.at).toISOString(), deadlineAnchorKind: "pre-commit-db-sample" }, { ...scope, routingGeneration });
  await disposeInstructionReceipt(tx, ctx.inboxId, { state: "applied", reason: "supervisor_join_initialized", interactionId: interaction.id, legId, operationId });
  return { status: "planned", commandId, plan, document: "supervisor" } as const;
}

/** A lead's Listen / Whisper / Barge on her open supervision. */
export async function setSupervisionMode(owner: EngineLease, args: { leadUserId: string; supervisionId: string; mode: Mode } & Meta): Promise<ModeResult> {
  const unavailable = modeRefusal(args.mode);
  if (unavailable) return refused(unavailable);
  return decide(owner, async d => {
    const [sup] = await d.tx.select().from(supervisions).where(eq(supervisions.id, args.supervisionId)).for("update");
    if (!sup || sup.leadUserId !== args.leadUserId) return refused("not_found");
    if (sup.endedAt) return refused("ended");
    const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, sup.interactionId)).for("update");
    if (interaction?.state !== "live") { await endSupervisionIn(d, sup, "call-ended", null); return refused("call_ended"); }
    const check = await canMonitor(d.tx, sup.leadUserId, interaction, sup.monitorSessionId);
    if (!check.ok) { await endSupervisionIn(d, sup, "scope_recheck", `${check.reason} at mode`, args); return refused("scope"); }
    if (sup.mode === args.mode) return { status: "ok", mode: sup.mode } as const;
    // Review I2: lead_busy holds for the whole session — a lead taking calls in the console may not whisper or barge
    // (back to listen, the safe direction, always may; going Available ends the session outright, `claimSession`).
    if (args.mode !== "listen" && await leadBusy(d.tx, sup.leadUserId)) return refused("lead_busy");
    if (args.mode !== "listen" && await coachTaken(d.tx, sup.interactionId, sup.id)) return refused("mode_taken");
    if (args.mode === "barge" && await partiesOn(d.tx, sup.interactionId, sup.id) >= PARTY_CAP) return refused("party_cap");
    // Leaving a proven whisper, the agent it coached is kept until the read-back proves the new mode: until then she is
    // still told she may be coached (`readSupervisionNotice`).
    const coachLegId = args.mode === "whisper" ? await coachFor(d, sup.interactionId, sup.targetUserId) : sup.appliedMode === "whisper" ? sup.coachLegId : null;
    if (args.mode === "whisper" && !coachLegId) return refused("no_agent");
    await changeMode(d, sup, args.mode, coachLegId, { by: "lead", meta: args });
    return { status: "ok", mode: args.mode } as const;
  });
}

/** The lead's credential could not be minted after the start was decided: the supervision ends (`join_failed`) at once. */
export async function abandonSupervision(owner: EngineLease, supervisionId: string, detail: string): Promise<void> {
  await decide(owner, async d => {
    const [sup] = await d.tx.select().from(supervisions).where(eq(supervisions.id, supervisionId)).for("update");
    if (sup) await endSupervisionIn(d, sup, "join_failed", detail);
  });
}

/** Stop listening. Idempotent on an ended supervision. */
export async function endSupervision(owner: EngineLease, args: { leadUserId: string; supervisionId: string } & Meta): Promise<EndResult> {
  return decide(owner, async d => {
    const [sup] = await d.tx.select().from(supervisions).where(eq(supervisions.id, args.supervisionId)).for("update");
    if (!sup || sup.leadUserId !== args.leadUserId) return { status: "refused", reason: "not_found" } as const;
    await endSupervisionIn(d, sup, "stopped", null, args);
    return { status: "ended" } as const;
  });
}

// ---------------------------------------------------------------- inside other decisions

/** One mode change, by the lead or by the system: the row, the command (once the lead is in the room), the event, the log. */
async function changeMode(d: Decision, sup: Supervision, mode: Mode, coachLegId: string | null,
  how: { by: "lead"; meta: Meta } | { by: "system"; reason: "coached_agent_left" | "party_cap" | "mode_unproven"; trigger: string }): Promise<void> {
  const system = how.by === "system";
  await d.tx.update(supervisions).set({ mode, coachLegId, modeAskedAt: sql`clock_timestamp()`, modeCommandId: null,
    ...(system ? { droppedAt: sql`clock_timestamp()`, droppedReason: how.reason } : { droppedAt: null, droppedReason: null }) })
    .where(eq(supervisions.id, sup.id));
  // Review M1: leaving whisper names the leg she stops coaching, so only that leg's end waits for it (the executor's fence).
  const uncoaches = mode !== "whisper" && (sup.mode === "whisper" || sup.appliedMode === "whisper") ? sup.coachLegId : null;
  const commandId = sup.joinedAt && sup.legId ? await memberSetCommand(d, { ...sup, mode, coachLegId }, false, undefined, uncoaches) : null;
  await d.event("supervision.mode_changed", { supervisionId: sup.id, from: sup.mode, to: mode, by: how.by, leadUserId: sup.leadUserId, coachLegId,
    commandId, ...(system ? { reason: how.reason, trigger: how.trigger } : {}) }, scopeOf(sup));
  await logAccess(d.tx, { userId: sup.leadUserId, action: "supervision.mode", subject: `call:${sup.interactionId}`, meta: how.by === "lead" ? how.meta : undefined,
    detail: { supervisionId: sup.id, from: sup.mode, to: mode, by: how.by, ...(system ? { reason: how.reason } : {}) } });
}

/**
 * The `member.set` for a supervision's mode, on the lead's leg. Back to listen is preemptive: it mutes before anything
 * else. `ending` (review I1): the mute an ended supervision sends while her leg is still in the room — it is no mode of
 * the supervision (`mode_command_id` is left alone) and its own fence branch allows only `Muted=true, Coaching=false`.
 */
async function memberSetCommand(d: Decision, sup: Supervision, ending = false, revised?: ResourceExpectation[], uncoaches: string | null = null): Promise<string> {
  const { tx } = d;
  const scope = scopeOf(sup);
  const legId = sup.legId!;
  const [admission] = await tx.select({ mediaSessionId: admissions.mediaSessionId }).from(admissions)
    .where(and(eq(admissions.legId, legId), eq(admissions.role, "supervisor")));
  // Last intent wins: a mode change of this leg never sent is superseded (cancelled with its operation).
  const stale = await tx.update(commands).set({ state: "cancelled", failureReason: "superseded_by_later_mode", settledAt: sql`clock_timestamp()` })
    .where(and(eq(commands.interactionId, sup.interactionId), eq(commands.state, "pending"),
      sql`${commands.desiredEffect}->>'kind' = 'member.set' AND ${commands.desiredEffect}->>'legId' = ${legId}`,
      sql`NOT EXISTS (SELECT 1 FROM command_submissions s WHERE s.command_id = ${commands.id})`)).returning({ operationId: commands.operationId });
  for (const c of stale) await tx.update(operations).set({ state: "cancelled", failureReason: "superseded_by_later_mode", settledAt: sql`clock_timestamp()` })
    .where(and(eq(operations.id, c.operationId), inArray(operations.state, ["planned", "in_flight"])));
  const [resource] = await tx.select().from(resources).where(eq(resources.id, legId));
  const listen = ending || sup.mode === "listen";
  const expectations = revised ?? await d.revise([{ resourceId: legId, kind: "leg", observedRevision: resource.currentRevision, barrierSeq: resource.barrierSeq }], listen);
  const operationId = newId("opr"), commandId = newId("cmd");
  await tx.insert(operations).values({ id: operationId, ...scope, kind: "set-supervisor-mode", effectObservation: "member.set.read",
    effectDeadline: sql`clock_timestamp() + ${MEMBER_SET_EFFECT_SECONDS} * interval '1 second'` });
  await tx.insert(commands).values({ id: commandId, operationId, ...scope, resourceId: legId,
    affectedResources: expectations.map(r => r.resourceId), resourceExpectations: expectations, fenceClass: "epoch-only",
    leaderEpoch: d.leaderEpoch, decisionSeq: d.seq, decisionOrdinal: d.ordinal(), routingGeneration: null, agentSessionGeneration: null,
    campaignEpoch: null, claimId: null, reservationRefs: [], attemptId: null, deadlineTokenId: null, policyRef: null, dependsOn: [],
    deadline: sql`clock_timestamp() + ${MEMBER_SET_EFFECT_SECONDS} * interval '1 second'`,
    desiredEffect: ending ? { kind: "member.set", legId, mediaSessionId: admission?.mediaSessionId ?? null, supervisionId: sup.id, mode: "listen",
      muted: true, coaching: false, coachLegId: null, ending: true }
      : { kind: "member.set", legId, mediaSessionId: admission?.mediaSessionId ?? null, supervisionId: sup.id, mode: sup.mode,
        muted: listen, coaching: sup.mode === "whisper", coachLegId: sup.mode === "whisper" ? sup.coachLegId : null, ...(uncoaches ? { uncoaches } : {}) },
    effectClass: "convergent", conflictClass: "ordinary", priority: listen ? "preemptive" : "normal", capabilityRefs: [] });
  if (!ending) await tx.update(supervisions).set({ modeCommandId: commandId }).where(eq(supervisions.id, sup.id));
  return commandId;
}

/**
 * Ends a supervision inside the caller's decision: the row, the lead's admission withdrawn and her leg ended (unless it
 * is already gone, or the room is ending), an unspent join token spent so a late join lands nowhere, her monitor session
 * ended, any unsent mode change cancelled — and the event and the access-log row.
 *
 * Review I1: a lead not proven muted (a whisper or barge, or a mode change still unsettled) is muted first — a
 * preemptive `Muted=true` queued before the terminate, which a still-pending mute holds back until it is sent; a lead
 * ended for losing access (`scope_recheck`) has her terminate queued first instead, never behind the mute. The agent is
 * told until the leg is gone (`readSupervisionNotice`), and the sweep sends the terminate again until it is.
 */
export async function endSupervisionIn(d: Decision, sup: Supervision, reason: SupervisionEndReason, detail: string | null, meta?: Meta): Promise<void> {
  const { tx } = d;
  const [ended] = await tx.update(supervisions).set({ endedAt: sql`clock_timestamp()`, endReason: reason, endDetail: detail?.slice(0, 200) ?? null })
    .where(and(eq(supervisions.id, sup.id), isNull(supervisions.endedAt))).returning({ id: supervisions.id });
  if (!ended) return;
  const scope = scopeOf(sup);
  let terminateCommandId: string | null = null;
  if (sup.legId) {
    await tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` })
      .where(and(eq(admissions.legId, sup.legId), eq(admissions.role, "supervisor"), eq(admissions.state, "admitted")));
    await tx.update(commands).set({ state: "cancelled", failureReason: "supervision_ended", settledAt: sql`clock_timestamp()` })
      .where(and(eq(commands.state, "pending"), sql`${commands.desiredEffect}->>'kind' = 'member.set' AND ${commands.desiredEffect}->>'legId' = ${sup.legId}`,
        sql`NOT EXISTS (SELECT 1 FROM command_submissions s WHERE s.command_id = ${commands.id})`));
    const [leg] = await tx.select({ state: legs.state }).from(legs).where(eq(legs.id, sup.legId));
    const [queued] = await tx.execute(sql`SELECT 1 FROM commands WHERE desired_effect->>'kind' = 'leg.terminate-obsolete'
      AND desired_effect->>'legId' = ${sup.legId} AND state NOT IN ('failed', 'cancelled') LIMIT 1`);
    // Her leg is gone already (she left), or the room ends with the call (CL-1): nothing to end.
    const inRoom = !!leg && leg.state !== "ended" && reason !== "lead-left" && reason !== "call-ended";
    const mute = inRoom && !!sup.joinedAt && (sup.appliedMode !== "listen" || (await memberSetsOf(d, sup.legId, SENT)).length > 0);
    const lostAccess = reason === "scope_recheck", terminate = inRoom && !queued;
    // Both preemptive, on the one leg: revised once, for the two commands (a resource is revised once per decision).
    const [resource] = mute && terminate ? await tx.select().from(resources).where(eq(resources.id, sup.legId)) : [];
    const shared = resource ? await d.revise([{ resourceId: sup.legId, kind: "leg", observedRevision: resource.currentRevision, barrierSeq: resource.barrierSeq }], true) : undefined;
    if (mute && !lostAccess) await memberSetCommand(d, sup, true, shared);
    if (terminate) terminateCommandId = (await queueTermination(d, scope, sup.legId, shared)).commandId;
    if (mute && lostAccess) await memberSetCommand(d, sup, true, shared);
  }
  if (sup.joinTokenId) await tx.update(joinTokens).set({ usedAt: sql`clock_timestamp()` }).where(and(eq(joinTokens.id, sup.joinTokenId), isNull(joinTokens.usedAt)));
  await tx.update(monitorSessions).set({ state: "ended", endedAt: sql`clock_timestamp()` })
    .where(and(eq(monitorSessions.id, sup.monitorSessionId), eq(monitorSessions.state, "active")));
  await d.event("supervision.ended", { supervisionId: sup.id, reason, detail, leadUserId: sup.leadUserId, mode: sup.mode, legId: sup.legId, terminateCommandId }, scope);
  await logAccess(tx, { userId: sup.leadUserId, action: "supervision.end", subject: `call:${sup.interactionId}`, meta,
    detail: { supervisionId: sup.id, reason, by: reason === "stopped" ? "lead" : "system", ...(detail ? { detail } : {}) } });
}

/**
 * The scope recheck (plan 04 Phase 4; CV-3: immediate), in the caller's decision: every open supervision of the call is
 * judged again — the call over ends it; `canMonitor` failing ends it (`scope_recheck`) and terminates the lead's leg; an
 * external-anchored transfer ends it; the coached agent gone drops a whisper to listen; a three-way drops a barger to
 * listen (TX-10). Called from every transfer, consult step, hand-over, external transfer, hold cap, lost agent and the
 * lead's deactivation.
 */
export async function recheckSupervisions(d: Decision, interactionId: string, trigger: string,
  opts: { external?: boolean; threeWay?: boolean } = {}): Promise<void> {
  const open = await openSupervisions(d, interactionId);
  if (!open.length) return;
  const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, interactionId));
  for (const sup of open) {
    if (interaction?.state !== "live") { await endSupervisionIn(d, sup, "call-ended", trigger); continue; }
    const check = await canMonitor(d.tx, sup.leadUserId, interaction, sup.monitorSessionId);
    if (!check.ok) { await endSupervisionIn(d, sup, "scope_recheck", `${check.reason} at ${trigger}`); continue; }
    if (opts.external) { await endSupervisionIn(d, sup, "external_transfer", trigger); continue; }
    if (sup.mode === "whisper" && !(await coachStillOn(d, sup.coachLegId))) await changeMode(d, sup, "listen", null, { by: "system", reason: "coached_agent_left", trigger });
    else if (sup.mode === "barge" && opts.threeWay) await changeMode(d, sup, "listen", null, { by: "system", reason: "party_cap", trigger });
  }
}

/** Every open supervision of the call ends (the call closed: `onInteractionClosed`; a sensitive-details pause). */
export async function endSupervisionsOnCall(d: Decision, interactionId: string, reason: "call-ended" | "sensitive_pause", detail: string | null = null): Promise<void> {
  for (const sup of await openSupervisions(d, interactionId)) await endSupervisionIn(d, sup, reason, detail);
}

/**
 * CV-3: a lead's account switched off (or no longer a lead): every supervision of hers ends at once. Review I2: she
 * went Available in the console (`claimSession`) — `lead_busy`, in that decision.
 */
export async function endSupervisionsOfLead(d: Decision, leadUserId: string, detail: string,
  reason: "scope_recheck" | "lead_busy" = "scope_recheck"): Promise<void> {
  const open = await d.tx.select().from(supervisions).where(and(eq(supervisions.leadUserId, leadUserId), isNull(supervisions.endedAt))).for("update");
  for (const sup of open) await endSupervisionIn(d, sup, reason, detail);
}

/** A supervisor's monitor authority, for the join's currency (`agentAuthorityCurrent`): her session current, the supervision open. */
export async function supervisorAuthorityCurrent(d: Decision, admission: typeof admissions.$inferSelect): Promise<boolean> {
  const [sup] = await d.tx.select().from(supervisions).where(eq(supervisions.legId, admission.legId!)).for("share");
  if (!sup || sup.endedAt) return false;
  const [session] = await d.tx.select().from(monitorSessions).where(eq(monitorSessions.id, sup.monitorSessionId)).for("share");
  return session?.state === "active" && session.generation === sup.monitorSessionGeneration && !!(await leadUser(d, sup.leadUserId));
}

/** The lead's join was confirmed (`effectJoin`): she is in the room; a mode asked before the join is applied now. */
export async function onSupervisorJoined(d: Decision, admission: typeof admissions.$inferSelect, causedByObservationId: string | null): Promise<void> {
  const [sup] = await d.tx.select().from(supervisions).where(eq(supervisions.legId, admission.legId!)).for("update");
  if (!sup || sup.endedAt || sup.joinedAt) return;
  // Review M2: the join's own listen (the document's `muted="true"`) is claimed only once a participant read proves it
  // (`readSupervisorLegs`); until then the strip says it is checking.
  await d.tx.update(supervisions).set({ joinedAt: sql`clock_timestamp()` }).where(eq(supervisions.id, sup.id));
  await d.tx.update(legs).set({ state: "answered", answeredAt: sql`COALESCE(answered_at, clock_timestamp())` }).where(eq(legs.id, admission.legId!));
  const scope = scopeOf(sup);
  await d.event("supervision.joined", { supervisionId: sup.id, legId: sup.legId, mode: sup.mode }, causedByObservationId ? { ...scope, causedByObservationId } : scope);
  if (sup.mode === "listen") return;
  const joined = { ...sup, joinedAt: new Date() };
  // A whisper asked before the join: its agent may have left meanwhile.
  if (sup.mode === "whisper" && !(await coachStillOn(d, sup.coachLegId))) {
    await changeMode(d, joined, "listen", null, { by: "system", reason: "coached_agent_left", trigger: "joined" });
    return;
  }
  await memberSetCommand(d, joined);
}

/** The lead's leg left the room, or ended before it joined: her monitoring is over. */
export async function onSupervisorLeft(d: Decision, legId: string, causedByObservationId: string | null): Promise<void> {
  const [sup] = await d.tx.select().from(supervisions).where(eq(supervisions.legId, legId)).for("update");
  if (!sup) return;
  await d.tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` })
    .where(and(eq(admissions.legId, legId), eq(admissions.role, "supervisor"), eq(admissions.state, "admitted")));
  await endSupervisionIn(d, sup, "lead-left", causedByObservationId ? `observation ${causedByObservationId}` : null);
}

/** A participant read proved a `member.set` (the executor's read-back, RN-8, the inventory): the mode is applied. */
export async function onMemberSetRead(d: Decision, command: Command, source: "executor-read-after-write" | "rn8-lookup"): Promise<void> {
  const scope = { tenantId: command.tenantId, clientId: command.clientId!, interactionId: command.interactionId! };
  const [effected] = await d.tx.update(operations).set({ state: "effected", settledAt: sql`clock_timestamp()` })
    .where(and(eq(operations.id, command.operationId), inArray(operations.state, ["planned", "in_flight"]))).returning({ id: operations.id });
  if (effected) await d.event("operation.effected", { operationId: command.operationId, commandId: command.id, evidence: "member.set.read" }, scope);
  const [sup] = await d.tx.select().from(supervisions).where(eq(supervisions.id, String(command.desiredEffect.supervisionId))).for("update");
  if (!sup) return;
  const mode = String(command.desiredEffect.mode) as Mode;
  // Review C1: an earlier mode change found effected (applied late, after a later one was proven), or one read after
  // the supervision ended, is still what the lead IS — never thrown away.
  if (sup.endedAt || sup.modeCommandId !== command.id) {
    await observeMode(d, sup, mode, typeof command.desiredEffect.coachLegId === "string" ? command.desiredEffect.coachLegId : null, source, command.id);
    return;
  }
  await d.tx.update(supervisions).set({ appliedMode: mode, appliedAt: sql`clock_timestamp()`, ...(mode === "whisper" ? {} : { coachLegId: null }) })
    .where(eq(supervisions.id, sup.id));
  await d.event("supervision.mode_applied", { supervisionId: sup.id, mode, commandId: command.id, source }, scope);
}

/**
 * Review C1 / I1: what the provider showed of the lead's participant (a read, or an earlier command found effected),
 * against the record. The record takes it at once (`applied_mode`: the strip, the banner and the one-coach rule follow
 * it), and then, failing safe:
 *  - an open supervision whose proven mode differs from the mode asked, with no mode change of hers still being sent
 *    or read (pending / submitted), drops to listen (`mode_unproven`, a preemptive mute) — at once when the lead is
 *    louder than asked; when quieter, only once nothing is unsettled (an uncertain change may still land). A listen
 *    that is then not proven in `MEMBER_SET_EFFECT_SECONDS` ends the supervision and her leg (the sweep);
 *  - an ended one whose lead is still in the room and not muted is muted again (`ending`).
 */
async function observeMode(d: Decision, sup: Supervision, observed: Mode | null, coach: string | null, source: string, commandId: string | null = null): Promise<void> {
  const scope = scopeOf(sup);
  const coachLegId = observed === "whisper" ? coach ?? sup.coachLegId : sup.mode === "whisper" ? sup.coachLegId : null;
  // Re-review N5: `null` is a read that showed her unmuted but not whether she coaches — unknown, never claimed as a
  // mode (applied goes back to unproven) and treated as the loudest it could be.
  if (observed !== sup.appliedMode || coachLegId !== sup.coachLegId || observed === null) {
    await d.tx.update(supervisions).set(observed === null ? { appliedMode: null, appliedAt: null, coachLegId }
      : { appliedMode: observed, appliedAt: sql`clock_timestamp()`, coachLegId }).where(eq(supervisions.id, sup.id));
    // Third review M-3: an unknown read is always on the record (the banner reads it as "may be heard"), even when
    // nothing was proven before it (the join's own null).
    const [last] = observed === null ? await d.tx.execute<{ unread: string | null }>(sql`SELECT payload->>'unread' AS unread FROM call_events
      WHERE interaction_id = ${sup.interactionId} AND type = 'supervision.mode_observed' AND payload->>'supervisionId' = ${sup.id}
      ORDER BY log_position DESC LIMIT 1`) : [];
    if (observed !== sup.appliedMode || coachLegId !== sup.coachLegId || (observed === null && last?.unread !== "coaching"))
      await d.event("supervision.mode_observed", { supervisionId: sup.id, from: sup.appliedMode, to: observed, asked: sup.endedAt ? null : sup.mode,
        coachLegId: observed === "whisper" ? coachLegId : null, source, commandId, ...(observed === null ? { unread: "coaching" } : {}) }, scope);
  }
  const now = { ...sup, appliedMode: observed, coachLegId };
  if (!sup.legId) return;
  const sending = await memberSetsOf(d, sup.legId, ["pending", "submitted"], commandId);
  if (sup.endedAt) {
    if (observed !== "listen" && !sending.some(c => c.mode === "listen")) await memberSetCommand(d, now, true);
    return;
  }
  if (observed === sup.mode && (observed !== "whisper" || coachLegId === sup.coachLegId)) return;
  if (sending.length) return; // her own read-back follows
  if (observed !== null && AUDIBLE[observed] <= AUDIBLE[sup.mode] && (await memberSetsOf(d, sup.legId, SENT, commandId)).length) return;
  await changeMode(d, now, "listen", observed === "whisper" ? coachLegId : null, { by: "system", reason: "mode_unproven", trigger: source });
}

// ---------------------------------------------------------------- the tick

/** Review I1: an uncertain or failed terminate of an ended supervision's leg still in the room is sent again after this. */
export const SUPERVISOR_TERMINATE_RETRY_SECONDS = 10;
/**
 * Beside the other sweeps: a supervision whose lead never joined within its window ends (`join_failed`, the leg ended
 * if one was admitted); one whose lead no longer passes `canMonitor` (switched off, no longer a lead) ends at once
 * (`scope_recheck`); one on a call that ended ends; one whose lead takes calls in the console ends (`lead_busy`, review
 * I2 — a console session that never claimed, the claim itself ends it at once); a mode asked and not proven within
 * `MEMBER_SET_EFFECT_SECONDS` fails safe (review C1: a whisper or barge drops to listen, a listen not proven ends it,
 * `mode_unproven`); an ended supervision's leg still in the room is terminated again (review I1, a lead ended for
 * losing access first); and each notice an agent was first shown is logged (`supervision.agent_notified`).
 */
export async function sweepSupervisions(owner: EngineLease): Promise<void> {
  const unproven = sql`(s.joined_at IS NOT NULL AND s.applied_mode IS DISTINCT FROM s.mode
    AND GREATEST(s.mode_asked_at, s.joined_at) + ${MEMBER_SET_EFFECT_SECONDS} * interval '1 second' <= clock_timestamp())`;
  const due = await db.execute<{ id: string }>(sql`SELECT s.id FROM supervisions s JOIN interactions i ON i.id = s.interaction_id
    JOIN users u ON u.id = s.lead_user_id
    WHERE s.ended_at IS NULL AND (i.state <> 'live' OR u.deactivated_at IS NOT NULL OR (u.role <> 'admin' AND NOT u.team_lead)
      OR (s.joined_at IS NULL AND s.started_at + ${SUPERVISION_JOIN_SECONDS} * interval '1 second' <= clock_timestamp())
      OR ${agentStateSql(sql`u.id`)} IN ('available', 'busy') OR ${unproven})
    ORDER BY s.started_at LIMIT 50`);
  for (const row of due) await tickItem(owner, "supervision", row.id, () => decide(owner, async d => {
    const [sup] = await d.tx.select().from(supervisions).where(eq(supervisions.id, row.id)).for("update");
    if (!sup || sup.endedAt) return;
    const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, sup.interactionId));
    if (interaction?.state !== "live") return endSupervisionIn(d, sup, "call-ended", "sweep");
    const check = await canMonitor(d.tx, sup.leadUserId, interaction, sup.monitorSessionId);
    if (!check.ok) return endSupervisionIn(d, sup, "scope_recheck", `${check.reason} at sweep`);
    const [late] = await d.tx.execute(sql`SELECT 1 FROM supervisions WHERE id = ${sup.id} AND joined_at IS NULL
      AND started_at + ${SUPERVISION_JOIN_SECONDS} * interval '1 second' <= clock_timestamp()`);
    if (late) return endSupervisionIn(d, sup, "join_failed", "not joined in time");
    if (await leadBusy(d.tx, sup.leadUserId)) return endSupervisionIn(d, sup, "lead_busy", "taking calls in the console at sweep");
    const [stuck] = await d.tx.execute(sql`SELECT 1 FROM supervisions s WHERE s.id = ${sup.id} AND ${unproven}`);
    if (!stuck) return;
    if (sup.mode === "listen") return endSupervisionIn(d, sup, "mode_unproven", `listen not proven (applied ${sup.appliedMode ?? "unknown"})`);
    await changeMode(d, sup, "listen", sup.appliedMode === "whisper" ? sup.coachLegId : null, { by: "system", reason: "mode_unproven", trigger: "sweep" });
  }));
  // Review I1: the lead's leg outlives its supervision only until a terminate is proven — sent again while it is in the
  // room and no terminate of it is still pending or in flight (one already sent is retried after a pause).
  const lingering = await db.execute<{ id: string; leg_id: string }>(sql`SELECT s.id, s.leg_id FROM supervisions s
    JOIN legs l ON l.id = s.leg_id AND l.state <> 'ended' JOIN interactions i ON i.id = s.interaction_id AND i.state = 'live'
    WHERE s.ended_at IS NOT NULL AND s.end_reason NOT IN ('lead-left', 'call-ended') AND NOT ${leadLeft(sql`s.leg_id`)}
      AND NOT EXISTS (SELECT 1 FROM commands c WHERE c.desired_effect->>'kind' = 'leg.terminate-obsolete' AND c.desired_effect->>'legId' = s.leg_id
        AND ((c.state IN ('pending', 'submitted') AND c.deadline > clock_timestamp())
          OR c.created_at + ${SUPERVISOR_TERMINATE_RETRY_SECONDS} * interval '1 second' > clock_timestamp() OR EXISTS (SELECT 1 FROM command_submissions cs WHERE cs.command_id = c.id
            AND cs.pre_send_at + ${SUPERVISOR_TERMINATE_RETRY_SECONDS} * interval '1 second' > clock_timestamp())))
    ORDER BY (s.end_reason = 'scope_recheck') DESC, s.ended_at LIMIT 20`);
  for (const row of lingering) await tickItem(owner, "supervision-terminate", row.id, () => decide(owner, async d => {
    const [sup] = await d.tx.select().from(supervisions).where(eq(supervisions.id, row.id)).for("update");
    const [leg] = await d.tx.select().from(legs).where(eq(legs.id, row.leg_id)).for("update");
    if (!sup?.endedAt || !leg || leg.state === "ended") return;
    await retireExpiredTerminations(d, leg.id);
    const { commandId } = await queueTermination(d, scopeOf(sup), leg.id);
    await d.event("supervision.terminate_resent", { supervisionId: sup.id, legId: leg.id, terminateCommandId: commandId, reason: sup.endReason }, scopeOf(sup));
  }));
  const told = await db.execute<{ id: string }>(sql`SELECT s.id FROM supervisions s WHERE jsonb_array_length(s.agent_notices) >
    (SELECT count(*) FROM call_events e WHERE e.interaction_id = s.interaction_id AND e.type = 'supervision.agent_notified' AND e.payload->>'supervisionId' = s.id)
    ORDER BY s.agent_notified_at LIMIT 50`);
  for (const row of told) await tickItem(owner, "supervision-notice", row.id, () => decide(owner, async d => {
    const [sup] = await d.tx.select().from(supervisions).where(eq(supervisions.id, row.id)).for("update");
    if (!sup) return;
    const [logged] = await d.tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM call_events WHERE interaction_id = ${sup.interactionId}
      AND type = 'supervision.agent_notified' AND payload->>'supervisionId' = ${sup.id}`);
    for (const [index, notice] of sup.agentNotices.entries()) if (index >= logged.n)
      await d.event("supervision.agent_notified", { supervisionId: sup.id, mode: notice.mode, notifiedAt: notice.at, index,
        agentSessionId: notice.agentSessionId ?? null }, scopeOf(sup));
  }));
}

// ---------------------------------------------------------------- the participant read (review C1, I1, M2)

/** How often a lead's participant is read: while anything about it is unproven, and once it is. */
export const SUPERVISOR_READ_UNSETTLED_MS = 1000, SUPERVISOR_READ_STEADY_MS = 5000;
const supervisorReadAt = new Map<string, number>();
/**
 * Beside the tick, like 5d's pause reads: each lead's participant in the caller's room is read back — the join's listen
 * (review M2: never claimed from the document), and then for as long as she is there, so a mode Telnyx applies late (or
 * one nothing ordered) is seen whatever became of the command that asked for it (review C1). About once a second while
 * her mode is unproven, differs from the one asked, a change of hers is unsettled, or the supervision has ended with
 * her still in the room (review I1); every few seconds once proven. Each read goes to `observeMode` in one decision,
 * unless a newer proof or a newer send of hers has overtaken it.
 */
export async function readSupervisorLegs(engine: EngineLease, executor: ExecutorLease, reads: Pick<ProviderReads, "fetchParticipant">,
  opts: { stopped?: () => boolean; everyTime?: boolean } = {}): Promise<number> {
  // Third review M-4: the pass's own query goes through `tickItem` too, so a throw here is alerted (`tick_item_failed`,
  // sweep `supervisor-read-pass`) like any item's — the suite's and the harness's guards see it.
  let due: Array<{ id: string; scope: string; call_sid: string; conference_sid: string; unsettled: boolean }> = [];
  const listed = await tickItem(engine, "supervisor-read-pass", "due", async () => { due = await db.execute<typeof due[number]>(sql`
    SELECT s.id, lb.provider_scope AS scope, lb.provider_id AS call_sid, rb.provider_id AS conference_sid,
      (s.applied_mode IS NULL OR (s.ended_at IS NULL AND s.applied_mode IS DISTINCT FROM s.mode) OR (s.ended_at IS NOT NULL AND s.applied_mode <> 'listen')
        OR EXISTS (SELECT 1 FROM commands c WHERE c.desired_effect->>'kind' = 'member.set' AND c.desired_effect->>'legId' = s.leg_id
          AND (c.state IN ('pending', 'submitted', 'uncertain', 'unresolved') OR ${readFailedRecently}))) AS unsettled
    FROM supervisions s
    JOIN legs l ON l.id = s.leg_id AND l.state <> 'ended'
    JOIN interactions i ON i.id = s.interaction_id AND i.state = 'live'
    JOIN admissions a ON a.leg_id = s.leg_id AND a.role = 'supervisor'
    JOIN adapter_bindings lb ON lb.our_kind = 'leg' AND lb.our_id = s.leg_id AND lb.driver = ${driverConfig().id}
    JOIN adapter_bindings rb ON rb.our_kind = 'media_session' AND rb.our_id = a.media_session_id AND rb.driver = ${driverConfig().id}
    -- Third review M-2: an ended supervision's leg is read for as long as it is up (fast while not proven muted).
    WHERE s.joined_at IS NOT NULL
    ORDER BY s.started_at LIMIT 50`); });
  if (!listed) return 0;
  const now = Date.now();
  let looked = 0;
  for (const row of due) {
    if (opts.stopped?.()) break;
    if (!opts.everyTime && now - (supervisorReadAt.get(row.id) ?? 0) < (row.unsettled ? SUPERVISOR_READ_UNSETTLED_MS : SUPERVISOR_READ_STEADY_MS)) continue;
    supervisorReadAt.set(row.id, now);
    await tickItem(engine, "supervisor-read", row.id, async () => {
      const [{ at: readAt }] = await db.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
      const p = await reads.fetchParticipant(row.scope, row.conference_sid, row.call_sid);
      if (!p || typeof p.muted !== "boolean") return; // absent-now proves nothing (ES-5); her leaving is its own event
      // Re-review N5: unmuted with no `coaching` in the read is unknown (null), not barge.
      const observed: Mode | null = p.muted ? "listen" : typeof p.coaching !== "boolean" ? null : p.coaching ? "whisper" : "barge";
      const [coach] = observed === "whisper" && p.coachingCallSid ? await db.select({ id: adapterBindings.ourId }).from(adapterBindings)
        .where(and(eq(adapterBindings.providerId, p.coachingCallSid), eq(adapterBindings.ourKind, "leg"), eq(adapterBindings.providerScope, row.scope))) : [];
      await decide(engine, async d => {
        await lockExecutorLease(d.tx, executor);
        const [sup] = await d.tx.select().from(supervisions).where(eq(supervisions.id, row.id)).for("update");
        if (!sup?.legId || !sup.joinedAt) return;
        // Overtaken: a proof, or a send of hers, after this read began says more than it does. (Re-review N1: timestamps
        // are bound as ISO strings — a JS Date in a raw `sql` template is refused by the driver.)
        const readIso = new Date(readAt).toISOString(), appliedIso = sup.appliedAt ? new Date(sup.appliedAt).toISOString() : null;
        const [newer] = await d.tx.execute(sql`SELECT 1 WHERE ${appliedIso}::timestamptz > ${readIso}::timestamptz OR EXISTS (SELECT 1 FROM commands c
          JOIN command_submissions cs ON cs.command_id = c.id WHERE c.desired_effect->>'kind' = 'member.set' AND c.desired_effect->>'legId' = ${sup.legId}
            AND cs.pre_send_at >= ${readIso}::timestamptz)`);
        if (newer) return;
        await settleStaleMemberSets(d, sup, p, coach?.id ?? null);
        await observeMode(d, sup, observed, coach?.id ?? null, "participant-read");
      });
      looked++;
    });
  }
  for (const [id, at] of supervisorReadAt) if (now - at > 60_000) supervisorReadAt.delete(id);
  return looked;
}

/**
 * Re-review N3: a mode change of hers still unsettled (`uncertain`, or `unresolved` after RN-8's schedule) more than
 * `MEMBER_SET_EFFECT_SECONDS` after it was sent is settled from this read — the read is the truth: `accepted` when the
 * participant shows what it asked, otherwise `failed` (`participant_read_disagrees`). A whisper or barge waiting behind
 * it then goes; if it ever lands after all, the next read sees it (`observeMode`).
 */
async function settleStaleMemberSets(d: Decision, sup: Supervision, p: ParticipantRead, coachLegId: string | null): Promise<void> {
  const stale = await d.tx.execute<{ id: string; operation_id: string; desired_effect: Record<string, unknown> }>(sql`SELECT c.id, c.operation_id, c.desired_effect
    FROM commands c WHERE c.desired_effect->>'kind' = 'member.set' AND c.desired_effect->>'legId' = ${sup.legId} AND c.state IN ('uncertain', 'unresolved')
      AND EXISTS (SELECT 1 FROM command_submissions cs WHERE cs.command_id = c.id
        AND cs.pre_send_at + ${MEMBER_SET_EFFECT_SECONDS} * interval '1 second' <= clock_timestamp()) FOR UPDATE OF c`);
  for (const c of stale) {
    const effect = c.desired_effect;
    const matches = p.muted === (effect.muted === true) && (typeof p.coaching === "boolean" ? p.coaching === (effect.coaching === true) : effect.muted === true)
      && (effect.coaching !== true || effect.coachLegId === coachLegId);
    await d.tx.update(commands).set(matches ? { state: "accepted", failureReason: null, settledAt: sql`clock_timestamp()` }
      : { state: "failed", failureReason: "participant_read_disagrees", settledAt: sql`clock_timestamp()` }).where(eq(commands.id, c.id));
    await d.tx.update(operations).set({ state: matches ? "effected" : "failed", settledAt: sql`clock_timestamp()`,
      ...(matches ? {} : { failureReason: "participant_read_disagrees" }) })
      .where(and(eq(operations.id, c.operation_id), inArray(operations.state, ["planned", "in_flight", "unresolved"])));
    await d.tx.execute(sql`UPDATE unresolved_executions SET disposition = 'closed-by-evidence', last_evidence_at = clock_timestamp(),
      evidence = evidence || ${JSON.stringify([{ source: "participant-read", muted: p.muted, coaching: p.coaching ?? null, matches }])}::jsonb
      WHERE command_id = ${c.id} AND disposition = 'open'`);
    await d.event("supervision.command_settled_by_read", { supervisionId: sup.id, commandId: c.id, mode: effect.mode, matches }, scopeOf(sup));
  }
}

// ---------------------------------------------------------------- the reads

export interface SupervisionNotice { mode: Mode; byName: string; coachingMe: boolean }
/**
 * The agent's status read (`GET /api/agent/status` `supervision`): the one notice this session must see now on its live
 * call — barge, then a whisper coaching her, then listening — or null. A lead who only listens on a client whose policy
 * is silent listening is not shown (D3). Review I1: an ended supervision whose lead is still in the room is shown until
 * her leg is gone, at what the provider last proved (her end's mute, once proven, is listening).
 *
 * Delivering a notice is the record that the agent was told (review M1: every agent's, each time what she is shown
 * changes — after a blind transfer the new agent's too): an entry `{mode, at, agentSessionId}` appended to
 * `agent_notices`, and `agent_notified_at` / `agent_notified_mode` the latest. A timing fact the read path writes
 * directly, as a transfer's alerting point; the sweep logs each entry as `supervision.agent_notified`.
 */
/**
 * telnyx-recheck (real call int_VstDEVIrbwJ2Iufy): the lead's leg has left the room. Telnyx sends call-status
 * only for calls on the TeXML app, so a browser leg's end never reaches us there and `legs.state` stays `answered`; the
 * room's participant-leave is the evidence she can hear nothing and be heard by nobody.
 */
const leadLeft = (legId: SQL) => sql`EXISTS (SELECT 1 FROM observations o WHERE o.leg_id = ${legId} AND o.type = 'member.left' AND o.applied_at IS NOT NULL)`;

export async function readSupervisionNotice(agentSessionId: string): Promise<SupervisionNotice | null> {
  const rows = await db.execute<{ id: string; mode: Mode; applied_mode: Mode | null; coach_leg_id: string | null; my_leg: string; by_name: string;
    notice: string; ended: boolean; last_mine: Mode | null }>(sql`
    SELECT s.id, s.mode,
      -- Third review M-3: unproven because the last read showed her unmuted but not whether she coaches — told as a barge.
      CASE WHEN s.applied_mode IS NULL AND (SELECT e.payload->>'unread' FROM call_events e WHERE e.interaction_id = s.interaction_id
        AND e.type = 'supervision.mode_observed' AND e.payload->>'supervisionId' = s.id ORDER BY e.log_position DESC LIMIT 1) = 'coaching'
        THEN 'barge' ELSE s.applied_mode END AS applied_mode,
      s.coach_leg_id, l.id AS my_leg, COALESCE(NULLIF(u.name, ''), u.email) AS by_name, c.monitoring_notice AS notice,
      s.ended_at IS NOT NULL AS ended,
      (SELECT n->>'mode' FROM jsonb_array_elements(s.agent_notices) WITH ORDINALITY AS x(n, i) WHERE n->>'agentSessionId' = ${agentSessionId}
        ORDER BY i DESC LIMIT 1) AS last_mine
    FROM supervisions s
    JOIN admissions a ON a.interaction_id = s.interaction_id AND a.role = 'agent' AND a.state = 'admitted'
    JOIN legs l ON l.id = a.leg_id AND l.agent_session_id = ${agentSessionId} AND l.state <> 'ended'
    JOIN interactions i ON i.id = s.interaction_id AND i.state = 'live'
    JOIN clients c ON c.id = s.client_id JOIN users u ON u.id = s.lead_user_id
    JOIN legs sl ON sl.id = s.leg_id
    WHERE s.ended_at IS NULL OR (s.joined_at IS NOT NULL AND sl.state <> 'ended' AND NOT ${leadLeft(sql`sl.id`)})
    ORDER BY s.started_at`);
  const shown = rows.map(r => {
    // What she must be told is the more audible of the mode asked (an ended one asks nothing: listen) and the mode the
    // provider last proved: a step back not yet proven, or a late apply (review C1), still says she may be heard.
    const asked: Mode = r.ended ? "listen" : r.mode;
    const effective: Mode = r.applied_mode && AUDIBLE[r.applied_mode] > AUDIBLE[asked] ? r.applied_mode : asked;
    const coachingMe = effective === "whisper" && r.coach_leg_id === r.my_leg;
    // Whisper coaching someone else, to this agent, is a lead listening.
    const mode: Mode = effective === "whisper" && !coachingMe ? "listen" : effective;
    const told = mode !== "listen" || r.notice === "always";
    return { ...r, effective, coachingMe, shownMode: mode, told, rank: mode === "barge" ? 0 : coachingMe ? 1 : 2 };
  }).filter(r => r.told).sort((a, b) => a.rank - b.rank);
  for (const r of shown) if (r.last_mine !== r.shownMode)
    await db.execute(sql`UPDATE supervisions SET agent_notified_at = clock_timestamp(), agent_notified_mode = ${r.shownMode},
      agent_notices = agent_notices || jsonb_build_array(jsonb_build_object('mode', ${r.shownMode}::text, 'at', clock_timestamp(), 'agentSessionId', ${agentSessionId}::text))
      WHERE id = ${r.id} AND (SELECT n->>'mode' FROM jsonb_array_elements(agent_notices) WITH ORDINALITY AS x(n, i)
        WHERE n->>'agentSessionId' = ${agentSessionId} ORDER BY i DESC LIMIT 1) IS DISTINCT FROM ${r.shownMode}::text`);
  const top = shown[0];
  return top ? { mode: top.shownMode, byName: top.by_name, coachingMe: top.coachingMe } : null;
}

export type ModeKey = SupervisionAvailability | "mode_taken" | "party_cap" | "no_agent";
export interface LeadSupervisionView {
  id: string; interactionId: string; state: "joining" | "live" | "ended"; mode: Mode; appliedMode: Mode | null;
  agentNames: string[]; coaching: string | null; startedAt: string; joinedAt: string | null;
  modes: Record<Mode, ModeKey>;
  dropped: { from: "whisper" | "barge"; to: "listen"; reason: "coached_agent_left" | "party_cap" | "mode_unproven"; at: string } | null;
  ended: { at: string; reason: SupervisionEndReason } | null;
  agentToldOnListen: boolean;
}
/** The lead's monitor strip (`GET /api/lead/supervise`): her open supervision, or one that ended in the last minute. `line`: the engine's modes. */
export async function readLeadSupervision(leadUserId: string, line: Record<Mode, SupervisionAvailability> = supervisionModes()): Promise<LeadSupervisionView | null> {
  const [sup] = await db.select().from(supervisions).where(and(eq(supervisions.leadUserId, leadUserId),
    sql`(${supervisions.endedAt} IS NULL OR ${supervisions.endedAt} > clock_timestamp() - ${SUPERVISION_VIEW_SECONDS} * interval '1 second')`))
    .orderBy(desc(supervisions.startedAt)).limit(1);
  if (!sup) return null;
  const agents = await agentsOnCall(db, sup.interactionId);
  const names = [...agents].sort((a, b) => Number(b.user_id === sup.targetUserId) - Number(a.user_id === sup.targetUserId)).map(a => a.name);
  if (!names.length) {
    const [target] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, sup.targetUserId));
    if (target) names.push(target.name || target.email);
  }
  const [client] = await db.execute<{ notice: string }>(sql`SELECT monitoring_notice AS notice FROM clients WHERE id = ${sup.clientId}`);
  const taken = await coachTaken(db, sup.interactionId, sup.id);
  const parties = await partiesOn(db, sup.interactionId, sup.id);
  const key = (mode: Mode): ModeKey => {
    const a = mode === "listen" || line.listen !== "yes" ? line.listen : line[mode];
    if (a !== "yes" || mode === "listen") return a;
    if (taken) return "mode_taken";
    if (mode === "barge" && sup.mode !== "barge" && parties >= PARTY_CAP) return "party_cap";
    if (mode === "whisper" && !agents.length) return "no_agent";
    return "yes";
  };
  const coachName = sup.mode === "whisper" ? agents.find(a => a.leg_id === sup.coachLegId)?.name ?? null : null;
  const iso = (v: Date | null) => v ? new Date(v).toISOString() : null;
  const droppedFrom = sup.droppedReason === "party_cap" || (sup.droppedReason === "mode_unproven" && sup.appliedMode !== "whisper") ? "barge" : "whisper";
  return { id: sup.id, interactionId: sup.interactionId, state: sup.endedAt ? "ended" : sup.joinedAt ? "live" : "joining", mode: sup.mode,
    appliedMode: sup.appliedMode, agentNames: names, coaching: coachName, startedAt: iso(sup.startedAt)!, joinedAt: iso(sup.joinedAt),
    modes: { listen: key("listen"), whisper: key("whisper"), barge: key("barge") },
    dropped: sup.droppedAt && (sup.droppedReason === "coached_agent_left" || sup.droppedReason === "party_cap" || sup.droppedReason === "mode_unproven")
      ? { from: droppedFrom, to: "listen", reason: sup.droppedReason, at: iso(sup.droppedAt)! } : null,
    ended: sup.endedAt && sup.endReason ? { at: iso(sup.endedAt)!, reason: sup.endReason } : null,
    agentToldOnListen: client?.notice !== "silent-listen-allowed" };
}

export interface BoardSupervision { id: string; byName: string; mine: boolean; mode: Mode }
/** Team's board (`GET /api/lead/agents`): per live call, who monitors it (a whisperer or barger first), and its parties. `line`: the engine's modes. */
export async function supervisionBoard(viewerId: string, interactionIds: string[], line: Record<Mode, SupervisionAvailability> = supervisionModes()): Promise<{ byCall: Map<string, { supervision: BoardSupervision | null; parties: number }>;
  supervise: Record<Mode, SupervisionAvailability>; leadBusy: boolean }> {
  const byCall = new Map<string, { supervision: BoardSupervision | null; parties: number }>();
  if (interactionIds.length) {
    // Review C1 / M8: a card says the more audible of the mode asked and the mode proven (a late Barge is a barge).
    const rows = await db.execute<{ id: string; interaction_id: string; mode: Mode; lead_user_id: string; by_name: string }>(sql`
      SELECT s.id, s.interaction_id, CASE WHEN s.applied_mode = 'barge' OR s.mode = 'barge' THEN 'barge'
          WHEN s.applied_mode = 'whisper' OR s.mode = 'whisper' THEN 'whisper' ELSE 'listen' END AS mode,
        s.lead_user_id, COALESCE(NULLIF(u.name, ''), u.email) AS by_name
      FROM supervisions s JOIN users u ON u.id = s.lead_user_id
      WHERE s.ended_at IS NULL AND s.interaction_id IN (${sql.join(interactionIds.map(id => sql`${id}`), sql`, `)})
      ORDER BY (s.mode = 'listen' AND COALESCE(s.applied_mode, 'listen') = 'listen'), s.started_at`);
    for (const id of new Set(interactionIds)) {
      const r = rows.find(x => x.interaction_id === id);
      byCall.set(id, { supervision: r ? { id: r.id, byName: r.by_name, mine: r.lead_user_id === viewerId, mode: r.mode } : null,
        parties: await partiesOn(db, id) });
    }
  }
  const [state] = await db.execute<{ state: string }>(sql`SELECT ${agentStateSql(viewerId)} AS state`);
  return { byCall, supervise: line, leadBusy: state.state === "available" || state.state === "busy" };
}

export interface SupervisionSpan { id: string; leadName: string; startedAt: string; endedAt: string | null; endReason: SupervisionEndReason | null;
  modes: Array<{ mode: Mode; at: string }> }
/**
 * Call detail (`GET /api/calls/[id]`): every supervision of the call, its modes over time, and — where a lead whispered
 * (asked, or read back from the provider) — whether that can be in the recording, as the recording's profile says it:
 * `yes`, `no`, or `unknown` (review M3: shown as unknown, never as "not in the recording"); null with no whisper.
 */
export async function supervisionSpansOf(interactionId: string): Promise<{ supervisions: SupervisionSpan[]; coachingInRecording: "yes" | "no" | "unknown" | null }> {
  const rows = await db.execute<{ id: string; lead_name: string; started_at: Date; ended_at: Date | null; end_reason: SupervisionEndReason | null;
    modes: Array<{ mode: Mode; at: string }> }>(sql`
    SELECT s.id, COALESCE(NULLIF(u.name, ''), u.email) AS lead_name, s.started_at, s.ended_at, s.end_reason,
      COALESCE((SELECT json_agg(json_build_object('mode', m.mode, 'at', m.at) ORDER BY m.at) FROM (
        SELECT e.payload->>'mode' AS mode, e.recorded_at AS at FROM call_events e
          WHERE e.interaction_id = s.interaction_id AND e.type = 'supervision.started' AND e.payload->>'supervisionId' = s.id
        UNION ALL SELECT e.payload->>'to', e.recorded_at FROM call_events e
          WHERE e.interaction_id = s.interaction_id AND e.type = 'supervision.mode_changed' AND e.payload->>'supervisionId' = s.id) m), '[]'::json) AS modes
    FROM supervisions s JOIN users u ON u.id = s.lead_user_id WHERE s.interaction_id = ${interactionId} ORDER BY s.started_at`);
  const spans = rows.map(r => ({ id: r.id, leadName: r.lead_name, startedAt: new Date(r.started_at).toISOString(),
    endedAt: r.ended_at ? new Date(r.ended_at).toISOString() : null, endReason: r.end_reason,
    modes: r.modes.map(m => ({ mode: m.mode, at: new Date(m.at).toISOString() })) }));
  const [observed] = await db.execute(sql`SELECT 1 FROM call_events WHERE interaction_id = ${interactionId} AND type = 'supervision.mode_observed'
    AND payload->>'to' = 'whisper' LIMIT 1`);
  const whispered = !!observed || spans.some(s => s.modes.some(m => m.mode === "whisper"));
  const [profile] = whispered ? await db.execute<{ captures: string | null }>(sql`SELECT p.captures_whisper AS captures FROM recordings r
    JOIN recording_profiles p ON p.id = r.profile_id WHERE r.interaction_id = ${interactionId} ORDER BY r.created_at DESC LIMIT 1`) : [];
  const captures = profile?.captures === "yes" || profile?.captures === "no" ? profile.captures : "unknown";
  return { supervisions: spans, coachingInRecording: whispered ? captures : null };
}

