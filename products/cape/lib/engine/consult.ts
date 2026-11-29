import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { admissions, interactions, joinTokens, legs } from "@/lib/db/schema/engine";
import { commands, operations } from "@/lib/db/schema/executor";
import { consults, transfers } from "@/lib/db/schema/hold-transfer";
import { queueVisits } from "@/lib/db/schema/never-stranded";
import { agentSessions } from "@/lib/db/schema/scope";
import { getDriver } from "@/lib/driver";
import { driverConfig } from "@/lib/driver/config";
import { warmTerminationRate } from "@/lib/outbound/rate-warm";
import { newId } from "@/lib/ids";
import { decide, type Decision } from "./decide";
import type { EngineLease } from "./lease";
import { tickItem } from "./tick-item";
import { currentSession, liveCustomer, myAdmission } from "./hold";
import { agentStillDeparting, holdCommand, queueTermination, REATTACH_WINDOW_SECONDS, requeueLostCaller, roomEnding, terminateWithdrawnAgentLegs } from "./reattach";
import { agentStateSql } from "./transfer";
import { callerIdOf, destinationCountryOf, destinationOf, EXTERNAL_KIND, externalCapacity, externalPresentSql, originateExternal, outsideReason, releaseExternalLeg,
  type Destination, type OutsideRefusalReason } from "./external-transfer";
import { ringingOutbound } from "./outbound";
import { countMiss } from "./assign";
import { recheckSupervisions } from "./supervise";

/**
 * Consult a colleague, hand over, three-way (plan 04 Phase 2, stage 5c; `02` TX-9 … TX-12).
 *
 * **Same room** (founder decision D1). The colleague (B) joins the caller's own conference while the
 * caller is on participant hold, so no leg ever moves between rooms: the mechanisms are the proven ones — hold, the
 * browser join, terminate. The one behaviour this changes: if the caller hangs up during a consult the room ends, and
 * the consult with it (`cancelConsultsAtEnd`).
 *
 * One `consults` row per ask (0041), one decision per step:
 *  - `consultCall` — Ann (A) asks Bea (B): the caller is held (span cause `consult`) and B alone is offered the call
 *    (`listOffers`' consult exception), with TX-4's timers: 10 s to reach her console, 20 s to answer, 10 s to join.
 *  - B's accept and join take the consult siblings of `transferAdmitsAccept`/`transferAdmitsJoin` (`consultEntry`);
 *    her confirmed join connects the consult and never unholds the caller (`consultHoldsCaller`).
 *  - `completeConsult` (Hand over): A's leg ends, the caller is unheld with B, who owns the call (`owner_user_id`);
 *    `transfer.completed{kind: warm}` so TX-12 attribution and reports read one vocabulary.
 *  - `conferenceConsult` (Three-way): the caller is unheld; three talk (TX-10's maximum).
 *  - `cancelConsult` (Back to caller): B's leg ends (or her ask is withdrawn), the caller is unheld with A.
 *  - `leaveCall`: Hang up while another agent is on the call. A's Leave while consulting is a Hand over (the caller is
 *    never left on hold with nobody to resume); B's ends the consult; either's in a three-way leaves the other the call.
 * B who declines, never answers or never joins fails the consult (TX-11): the caller STAYS on hold and A resumes —
 * a miss for B only when it reached her console and rang out (MS-2 family 8). A consult not conferenced is bounded at
 * 300 s on the engine clock (TX-9): then it ends as Back to caller.
 *
 * **Two agents in one room** (§5 risk 1) — the hooks into code that assumed one: `onAgentLeft` and
 * `supersedeAgentLegs` ask `consultOnAgentLost` before they rescue (B lost → the consult fails or the three-way ends;
 * A lost with B still in the room → A keeps the 45 s re-attach window, then the call passes to B); `hangUp` routes to
 * `leaveCall`; the hold cap and the call's end cancel an open consult; blind transfer and Hold are refused while one
 * is open.
 *
 * **Review 5c fixes.** C1: whenever the last agent is gone (`agentWithCallerSql`, one predicate), the caller falls back
 * as a single agent's does (`fallBackIfEmpty`). C2: the colleague is asked only on a confirmed hold (`holding`,
 * `settleHoldingConsult`). I1: with the owner's line down the colleague may Take the caller (`takeCaller`) or Leave, and
 * her Hang up is her Leave. I2: she has taken a call only once the caller became hers (`target_took_at`,
 * `consultOnlyLegSql`); the call's outcome is its owner's wrap-up (`ownerWrapUpFirstSql`).
 *
 * **Isolation** (`VoiceDriver.isolatesHeldMember`): a consult is safe only where a held caller is cut off from the
 * room both ways. Unproven = refused (`consult_unproven`) before anything is decided.
 *
 * **An outside number** (plan 04 Phase 5, stage 5f; `VoiceDriver.consultsExternal`, refused `consult_external_unproven`
 * until its own real run). The target is an allowlisted destination, checked as a blind external transfer checks it
 * (this client's allowlist, the caller ID, the outside-leg bounds and the ledger — `outside_limit`, `rate_unavailable`).
 * Once the caller's hold is proven it is dialled into the caller's room by the same `originateExternal` (sent once,
 * fenced), while the agent STAYS in it: C0 A1's wait is lifted for a consult only. `offered` is its dial, `alerted_at`
 * its phone ringing, `connected` its answer; busy / no answer / hanging up fail it (TX-11: the caller stays held, the
 * agent resumes). Hand over — or the agent's Leave, also from a three-way — is today's `external-anchored` transfer,
 * completed at once over that leg (`handOverOutside`), so TX-1, TX-2 and the cap apply unchanged. Back to caller, the
 * bound, the hold cap and D1 end the outside leg. The agent's line dropping ends it too, and the caller falls back as
 * a single agent's does (C1): nobody is left in a room with a stranger and a held caller.
 */
export const CONSULT_SETUP_SECONDS = 10;
export const CONSULT_ALERTING_SECONDS = 20;
export const CONSULT_CONNECT_SECONDS = 10;
/** TX-9: a consult not conferenced is bounded (plan 04 §7). */
export const CONSULT_MAX_SECONDS = 300;
/** The owner's re-attach window when her line drops with the colleague still in the room (= `REATTACH_WINDOW_SECONDS`). */
export const OWNER_REATTACH_SECONDS = 45;
export const CONSULT_NOTE_MAX = 280;
/** How long a resolved consult still rides the console's status read, so it can say how it ended. */
export const CONSULT_VIEW_SECONDS = 60;

const OPEN = ["holding", "offered", "accepted", "connected", "conferenced"] as const;
/** Review C2: how long an ask waits for the caller's hold to be confirmed before it gives up (`hold-failed`). */
export const CONSULT_HOLD_CONFIRM_SECONDS = 40;
type Consult = typeof consults.$inferSelect;
type Scope = { tenantId: string; clientId: string; interactionId: string };
type Agent = { userId: string; agentSessionId: string; generation: number };

export type ConsultRefusal = "stale_session" | "not_your_call" | "call_ended" | "not_connected" | "consult_open" | "consult_unproven"
  /** Stage 5f: an outside number — not proven on this line yet; then each of its own refusals (`outsideReason`). */
  | "consult_external_unproven" | OutsideRefusalReason;
/** Stage 5f: a colleague, or an allowlisted outside number (never a typed one). */
export type ConsultTarget = { kind: "agent"; userId: string } | { kind: "external"; destinationId: string };
export type ConsultResult = { status: "accepted"; consultId: string } | { status: "refused"; reason: ConsultRefusal };
export type ConsultActionResult = { status: "ok" } | { status: "refused"; reason: "stale_session" | "not_your_consult" | "not_connected" | "consult_closed" };
type FailureCause = "hold-failed" | "setup" | "no-answer" | "refused" | "connect" | "target-left";
export type LeaveResult = { status: "left" } | { status: "refused"; reason: "stale_session" | "not_on_call" | "not_shared" };
export type CloseReason = "handed-over" | "back-to-caller" | "three-way-ended" | "caller-hung-up" | "call-ended" | "originator-lost" | "taken-over" | "max-seconds" | "hold-cap";

// ---------------------------------------------------------------- the capability

let assumeIsolation = false, assumeExternal = false;
/** Test seam (`CAPE_TEST_ONLY_ASSUME_HELD_ISOLATION`, refused in production): consult on a driver whose isolation is unproven. */
export function configureConsult(next: { assumeIsolation: boolean; assumeExternal?: boolean }) {
  assumeIsolation = next.assumeIsolation; assumeExternal = next.assumeExternal ?? false;
}
/** The worker's switch from its environment (`lib/engine/main.ts`); the test seam never runs in production. */
export function consultSwitches(e: { CAPE_TEST_ONLY_ASSUME_HELD_ISOLATION?: "1"; CAPE_TEST_ONLY_ASSUME_EXTERNAL_CONSULT?: "1" }, nodeEnv: string | undefined) {
  if (e.CAPE_TEST_ONLY_ASSUME_HELD_ISOLATION && nodeEnv === "production") throw new Error("CAPE_TEST_ONLY_ASSUME_HELD_ISOLATION is a test seam: never in production");
  if (e.CAPE_TEST_ONLY_ASSUME_EXTERNAL_CONSULT && nodeEnv === "production") throw new Error("CAPE_TEST_ONLY_ASSUME_EXTERNAL_CONSULT is a test seam: never in production");
  return { assumeIsolation: e.CAPE_TEST_ONLY_ASSUME_HELD_ISOLATION === "1", assumeExternal: e.CAPE_TEST_ONLY_ASSUME_EXTERNAL_CONSULT === "1" };
}
export type ConsultAvailability = "yes" | "unproven" | "unsupported";
/** PRODUCT.md rule 4: no evidence = no. A driver with no path to evidence (Twilio, parked) is never switched on by the seam. */
export function consultAvailability(): ConsultAvailability {
  const isolation = getDriver().isolatesHeldMember;
  if (isolation === "unsupported") return "unsupported";
  return isolation.evidenceRef || assumeIsolation ? "yes" : "unproven";
}
/** Stage 5f: consulting an outside number — its own evidence (`VoiceDriver.consultsExternal`), or the harness's seam. */
export function externalConsultAvailability(): ConsultAvailability {
  const capability = getDriver().consultsExternal;
  if (capability === "unsupported") return "unsupported";
  return capability.evidenceRef || assumeExternal ? "yes" : "unproven";
}
/** The spike's fallback: the consult's hold also mutes the caller (`HeldMemberIsolation.consultHoldMutes`). */
export function consultHoldMutes(): boolean {
  const isolation = getDriver().isolatesHeldMember;
  return isolation !== "unsupported" && isolation.consultHoldMutes;
}

// ---------------------------------------------------------------- reads shared with the offer list and the engine

/** An ask on this call waiting for this user (offered, or accepted while her browser joins). */
export const consultForMeSql = (interactionId: unknown, userId: unknown) => sql`EXISTS (SELECT 1 FROM consults cf
  WHERE cf.interaction_id = ${interactionId} AND cf.target_user_id = ${userId} AND cf.state IN ('offered', 'accepted'))`;
/** The originator whose line dropped mid-consult or mid-three-way, still inside her window: hers to re-attach to. */
export const consultReattachSql = (interactionId: unknown, userId: unknown) => sql`EXISTS (SELECT 1 FROM consults cr
  WHERE cr.interaction_id = ${interactionId} AND cr.from_user_id = ${userId} AND cr.state IN ('connected', 'conferenced')
    AND cr.owner_lost_at + ${OWNER_REATTACH_SECONDS} * interval '1 second' > clock_timestamp())`;
/** The offer's `consult` field: who asks, and their note. */
export const consultOfferSql = (interactionId: unknown, userId: unknown) => sql<{ fromName: string; note: string | null } | null>`(SELECT
  json_build_object('fromName', COALESCE(NULLIF(cu.name, ''), cu.email), 'note', co.note) FROM consults co JOIN users cu ON cu.id = co.from_user_id
  WHERE co.interaction_id = ${interactionId} AND co.target_user_id = ${userId} AND co.state IN ('offered', 'accepted') LIMIT 1)`;
/** A leg a consult decision let go on purpose (handed over, left, sent back): never re-attached to, never hung up from. */
export const consultReleasedSql = (legIdColumn: unknown) => sql`EXISTS (SELECT 1 FROM call_events ce WHERE ce.type = 'consult.agent_released'
  AND ce.payload->>'legId' = ${legIdColumn})`;
/**
 * Ruling I2 (review 5c): the colleague's leg on a consult whose caller never became hers — she only consulted. Not a
 * call taken: not on her Today, not named in caller history, no wrap-up owed or accepted.
 */
export const consultOnlyLegSql = (legIdColumn: unknown) => sql`EXISTS (SELECT 1 FROM consults ct
  WHERE ct.target_leg_id = ${legIdColumn} AND ct.target_took_at IS NULL)`;
/**
 * Review C1 — the one predicate: an agent is with the caller only while an agent admission is still admitted AND its
 * join was confirmed (the admit operation effected: media established). A colleague still joining is not.
 */
export const agentWithCallerSql = (interactionId: unknown) => sql`EXISTS (SELECT 1 FROM admissions aw
  JOIN operations ow ON ow.id = aw.operation_id AND ow.state = 'effected'
  WHERE aw.interaction_id = ${interactionId} AND aw.role = 'agent' AND aw.state = 'admitted')`;
/**
 * Ruling I2: order a call's `wrapup.recorded` events so the wrap-up of the agent who owned the call (`owner_user_id`, set
 * once a consult made two agents) comes first. With no owner recorded, the latest wrap-up, as before.
 */
export const ownerWrapUpFirstSql = (eventAlias: ReturnType<typeof sql>, interactionAlias: ReturnType<typeof sql>) => sql`(SELECT ws.user_id
  FROM agent_sessions ws WHERE ws.id = ${eventAlias}.payload->>'agentSessionId') IS NOT DISTINCT FROM ${interactionAlias}.owner_user_id DESC`;
/** Busy for TX-3 and the pickers: being asked to consult. */
export const consultTargetBusySql = (userColumn: unknown) => sql`EXISTS (SELECT 1 FROM consults cb
  WHERE cb.target_user_id = ${userColumn} AND cb.state IN ('offered', 'accepted'))`;

async function openConsult(d: Decision, interactionId: string): Promise<Consult | undefined> {
  const [c] = await d.tx.select().from(consults).where(and(eq(consults.interactionId, interactionId), inArray(consults.state, [...OPEN]))).for("update");
  return c;
}
async function clock(d: Decision): Promise<Date> {
  const [row] = await d.tx.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
  return new Date(row.at);
}
const seconds = (from: Date | null, to: Date | null) => from && to ? Math.round((to.getTime() - from.getTime()) / 100) / 10 : null;
const scopeOf = (c: Consult): Scope => ({ tenantId: c.tenantId, clientId: c.clientId, interactionId: c.interactionId });

/** The admitted agent rows of this call (any session), with their users. */
async function admittedAgents(d: Decision, interactionId: string) {
  return d.tx.select({ admissionId: admissions.id, legId: legs.id, userId: agentSessions.userId, agentSessionId: legs.agentSessionId })
    .from(admissions).innerJoin(legs, eq(legs.id, admissions.legId)).innerJoin(agentSessions, eq(agentSessions.id, legs.agentSessionId))
    .where(and(eq(admissions.interactionId, interactionId), eq(admissions.role, "agent"), eq(admissions.state, "admitted")));
}

/**
 * Review C2: where the caller's hold stands — `confirmed` (the latest hold/unhold decision is a hold its evidence
 * effected), `pending` (a hold decided and not settled yet), or `none` (no hold, an unhold, or a hold that failed or was
 * superseded: `holdCall` re-asks in exactly these cases, review E3 B2).
 */
export async function holdStanding(d: Decision, interactionId: string): Promise<{ state: "confirmed" | "pending" | "none"; operationId: string | null }> {
  const [latest] = await d.tx.select({ id: operations.id, kind: operations.kind, state: operations.state }).from(operations)
    .where(and(eq(operations.interactionId, interactionId), inArray(operations.kind, ["hold-customer", "unhold-customer"])))
    .orderBy(desc(operations.createdAt), desc(operations.id)).limit(1);
  if (latest?.kind !== "hold-customer") return { state: "none", operationId: null };
  if (latest.state === "effected") return { state: "confirmed", operationId: latest.id };
  if (latest.state === "planned" || latest.state === "in_flight") return { state: "pending", operationId: latest.id };
  return { state: "none", operationId: latest.id };
}
async function agentWithCaller(d: Decision, interactionId: string): Promise<boolean> {
  const [row] = await d.tx.execute<{ yes: boolean }>(sql`SELECT ${agentWithCallerSql(interactionId)} AS yes`);
  return row.yes === true;
}
/**
 * Review C1: the last agent has gone (a consult step, a drop, the owner's window). The caller falls back exactly as a
 * single agent's caller does (E3 A1, `onAgentLeft`): held (unless a hold already stands), back in the queue as a
 * `rescue` visit with their place kept and max wait running → voicemail, `interaction.orphaned` with the re-attach
 * window, and nobody owns the call. Never unheld into an empty room. A consult still open with nobody in the room is
 * closed first. No-op while an agent is with the caller, or once the call or the caller is gone.
 */
export async function fallBackIfEmpty(d: Decision, scope: Scope, causedByObservationId: string | null): Promise<boolean> {
  const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, scope.interactionId)).for("update");
  if (interaction?.state !== "live" || await agentWithCaller(d, scope.interactionId)) return false;
  const customer = await liveCustomer(d, scope.interactionId);
  if (!customer) return false;
  const open = await openConsult(d, scope.interactionId);
  if (open) { await releaseTarget(d, open, "agents-lost", true, true); await close(d, open, "cancelled", "originator-lost"); }
  if (interaction.ownerUserId) await d.tx.update(interactions).set({ ownerUserId: null }).where(eq(interactions.id, interaction.id));
  if (getDriver().holdsMembers && (await holdStanding(d, scope.interactionId)).state === "none")
    await holdCommand(d, scope, customer.leg.id, customer.room.id, true, causedByObservationId);
  await requeueLostCaller(d, scope, causedByObservationId);
  const at = await clock(d);
  await d.event("interaction.orphaned", { cause: "consult-agents-lost", reattachWindowSeconds: REATTACH_WINDOW_SECONDS,
    reattachDeadline: new Date(at.getTime() + REATTACH_WINDOW_SECONDS * 1000).toISOString(), deadlineAnchorKind: "applied-at", previousOwner: interaction.ownerUserId },
    causedByObservationId ? { ...scope, causedByObservationId } : scope);
  return true;
}

/** Unhold the caller — only into a room an agent is in (review C1), and only if a hold stands. */
async function unholdCaller(d: Decision, scope: Scope): Promise<string | null> {
  if (!(await holdLatestIsHold(d, scope.interactionId))) return null;
  if (!(await agentWithCaller(d, scope.interactionId))) return null;
  const customer = await liveCustomer(d, scope.interactionId);
  if (!customer) return null;
  return (await holdCommand(d, scope, customer.leg.id, customer.room.id, false, null)).commandId;
}

/** A leg a consult decision ends on purpose: its admission withdrawn and its termination queued, marked released. */
async function releaseLeg(d: Decision, scope: Scope, legId: string, why: string, wrapUp = true): Promise<void> {
  const withdrawn = await d.tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` })
    .where(and(eq(admissions.legId, legId), eq(admissions.role, "agent"), eq(admissions.state, "admitted"))).returning({ id: admissions.id });
  const [leg] = await d.tx.select({ state: legs.state }).from(legs).where(eq(legs.id, legId));
  if (withdrawn.length && leg?.state !== "ended") {
    const { commandId } = await queueTermination(d, scope, legId);
    await d.event("consult.agent_released", { legId, why, wrapUp, terminateCommandId: commandId }, scope);
  } else await d.event("consult.agent_released", { legId, why, wrapUp, terminateCommandId: null }, scope);
}

/**
 * The colleague's side is over: her unspent join token spent (a join arriving late joins nobody), an admission of
 * hers withdrawn and its leg ended (`terminateWithdrawnAgentLegs`, as max wait withdraws one), and a leg she had in
 * the room marked released. `endLegs: false` on a call already over — its room ends them.
 */
async function releaseTarget(d: Decision, c: Consult, why: string, endLegs = true, lost = false): Promise<{ outsideMayBeLive: boolean }> {
  const scope = scopeOf(c);
  // Stage 5f: an outside party's leg is released as a failed transfer's is — an unsent dial called off, a sent one ended
  // (convergent: ending a call the room already ended is harmless). A termination queued = it may still be in the room.
  if (c.targetKind === "external") {
    if (!c.targetLegId) return { outsideMayBeLive: false };
    const { terminateCommandId } = await releaseExternalLeg(d, scope, c.targetLegId, `consult:${why}`);
    await d.event("consult.external_released", { consultId: c.id, legId: c.targetLegId, why, terminateCommandId }, scope);
    return { outsideMayBeLive: terminateCommandId !== null };
  }
  if (c.targetAgentSessionId) {
    await d.tx.update(joinTokens).set({ usedAt: sql`clock_timestamp()` }).where(and(eq(joinTokens.agentSessionId, c.targetAgentSessionId),
      eq(joinTokens.interactionId, c.interactionId), sql`${joinTokens.usedAt} IS NULL`));
    const mine = await d.tx.select({ id: admissions.id }).from(admissions).innerJoin(legs, eq(legs.id, admissions.legId))
      .where(and(eq(admissions.interactionId, c.interactionId), eq(admissions.role, "agent"), eq(admissions.state, "admitted"),
        eq(legs.agentSessionId, c.targetAgentSessionId)));
    if (mine.length) {
      await d.tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` }).where(inArray(admissions.id, mine.map(m => m.id)));
      if (endLegs) await terminateWithdrawnAgentLegs(d, scope, mine.map(m => m.id));
    }
  }
  // `wrapUp`: she let go of a call that was hers (ruling I2: the caller became hers) on purpose, and owes its wrap-up — busy to
  // pickers until she saves it. A lost line, or a consult she only advised on, owes none.
  if (c.targetLegId) await d.event("consult.agent_released", { legId: c.targetLegId, why, wrapUp: !lost && !!c.targetTookAt, terminateCommandId: null }, scope);
  return { outsideMayBeLive: false };
}

async function close(d: Decision, c: Consult, state: "completed" | "cancelled", closeReason: CloseReason, extra: Partial<typeof consults.$inferInsert> = {},
  supervision: { external?: boolean } = {}) {
  const at = await clock(d);
  await d.tx.update(consults).set({ state, closeReason, resolvedAt: at, ownerLostAt: null, ...extra }).where(eq(consults.id, c.id));
  await d.event(state === "completed" ? "consult.completed" : "consult.cancelled", { consultId: c.id, closeReason, fromUserId: c.fromUserId,
    targetUserId: c.targetUserId, phase: c.state, consultSeconds: seconds(c.connectedAt, at), ...(extra.leftByUserId ? { leftByUserId: extra.leftByUserId } : {}) },
    scopeOf(c));
  // Stage 5e: every consult transition re-runs the monitoring scope recheck in its own decision (a hand-over drops a whisper).
  await recheckSupervisions(d, c.interactionId, `consult.${closeReason}`, supervision);
}

/** TX-11: the colleague did not come on, or left. The caller stays on hold; the originator resumes. */
async function failConsult(d: Decision, c: Consult, cause: FailureCause, detail: Record<string, unknown> = {}) {
  await releaseTarget(d, c, `failed:${cause}`, true, detail.by === "lost");
  const at = await clock(d);
  await d.tx.update(consults).set({ state: "failed", failureCause: cause, resolvedAt: at }).where(eq(consults.id, c.id));
  await d.event("consult.failed", { consultId: c.id, cause, targetUserId: c.targetUserId, setupSeconds: seconds(c.initiatedAt, c.alertedAt ?? at),
    alertingSeconds: c.alertedAt ? seconds(c.alertedAt, c.acceptedAt ?? at) : null, ...detail }, scopeOf(c));
  // MS-2 family 8: an ask that reached her console and rang out is her miss — never a decline, a failed join or one she never got.
  if (cause === "no-answer" && c.alertedAt && c.targetUserId) {
    const [target] = await d.tx.execute<{ id: string }>(sql`SELECT id FROM agent_sessions WHERE user_id = ${c.targetUserId} AND state = 'active'`);
    if (target) await countMiss(d, target.id, { interactionId: c.interactionId, consultId: c.id });
  }
  // Review C1: the originator's line may be down too — then nobody is with the caller.
  await fallBackIfEmpty(d, scopeOf(c), null);
  await recheckSupervisions(d, c.interactionId, `consult.failed:${cause}`);
}

/** TX-10: who owns the call moves (hand-over, an owner leaving a three-way, the owner's window running out). */
async function passOwnership(d: Decision, c: Consult, toUserId: string, reason: string) {
  const [i] = await d.tx.select({ owner: interactions.ownerUserId }).from(interactions).where(eq(interactions.id, c.interactionId));
  if (i?.owner === toUserId) return;
  await d.tx.update(interactions).set({ ownerUserId: toUserId }).where(eq(interactions.id, c.interactionId));
  await d.event("consult.owner_passed", { consultId: c.id, fromUserId: i?.owner ?? null, toUserId, reason }, scopeOf(c));
}

/** Any hold decision is the latest (even a failed one): an unhold is still worth sending to be sure. */
async function holdLatestIsHold(d: Decision, interactionId: string): Promise<boolean> {
  const [latest] = await d.tx.select({ kind: operations.kind }).from(operations).where(and(eq(operations.interactionId, interactionId),
    inArray(operations.kind, ["hold-customer", "unhold-customer"]))).orderBy(desc(operations.createdAt), desc(operations.id)).limit(1);
  return latest?.kind === "hold-customer";
}

// ---------------------------------------------------------------- the ask

export async function consultCall(owner: EngineLease, args: Agent & { interactionId: string; target: ConsultTarget; note: string | null }): Promise<ConsultResult> {
  // Refused before anything is decided — no hold, no row — where a held caller is not proven cut off from the room, or
  // (stage 5f) an outside number in that room is not proven on this line by its own run.
  if (consultAvailability() !== "yes") return { status: "refused", reason: "consult_unproven" };
  if (args.target.kind === "external" && externalConsultAvailability() !== "yes") return { status: "refused", reason: "consult_external_unproven" };
  const result = await consultDecision(owner, args);
  // Stage 5f, as `transferCall` (REVIEW-2 IA): an outside number with no rate is refused at once; its rate is looked up in
  // the background (never in this request), so the next try finds it.
  if (result.status === "refused" && result.reason === "rate_unavailable" && args.target.kind === "external") {
    const [call] = await db.select({ clientId: interactions.clientId }).from(interactions).where(eq(interactions.id, args.interactionId));
    if (call) void destinationCountryOf(db, args.target.destinationId, call.clientId).then(country => warmTerminationRate(driverConfig().id, country), () => {});
  }
  return result;
}

async function consultDecision(owner: EngineLease, args: Parameters<typeof consultCall>[1]): Promise<ConsultResult> {
  const target = args.target;
  return decide(owner, async d => {
    const { tx } = d;
    const session = await currentSession(d, args);
    if (!session) return { status: "refused", reason: "stale_session" } as const;
    const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, args.interactionId)).for("update");
    if (!interaction || interaction.tenantId !== session.tenantId) return { status: "refused", reason: "not_your_call" } as const;
    if (interaction.state !== "live") return { status: "refused", reason: "call_ended" } as const;
    if (await ringingOutbound(d, interaction.id)) return { status: "refused", reason: "not_connected" } as const;
    const customer = await liveCustomer(d, interaction.id);
    if (!customer) return { status: "refused", reason: "call_ended" } as const;
    const mine = await myAdmission(d, interaction.id, session.id, interaction.routingGeneration);
    if (!mine) return { status: "refused", reason: "not_your_call" } as const;
    // One at a time (TX-10): no second consult, none while a transfer is open, none with anyone else in the room.
    const [busy] = await tx.execute<{ yes: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM transfers t WHERE t.interaction_id = ${interaction.id}
        AND (t.state IN ('offered', 'accepted') OR t.return_state IN ('offered', 'accepted'))) OR ${externalPresentSql(customer.room.id)} AS yes`);
    if (await openConsult(d, interaction.id) || busy.yes || (await admittedAgents(d, interaction.id)).some(a => a.legId !== mine.leg.id))
      return { status: "refused", reason: "consult_open" } as const;
    const scope: Scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
    let destination: Destination | null = null;
    if (target.kind === "agent") {
      // TX-3: never H1–H7 — a colleague who is busy, in wrap-up, Away or offline refuses.
      if (target.userId === session.userId) return { status: "refused", reason: "target_unavailable" } as const;
      const [row] = await tx.execute<{ state: string; member: boolean }>(sql`SELECT ${agentStateSql(target.userId)} AS state,
        EXISTS (SELECT 1 FROM agent_sessions s WHERE s.user_id = ${target.userId} AND s.tenant_id = ${session.tenantId}) AS member`);
      if (!row.member || row.state !== "available") return { status: "refused", reason: "target_unavailable" } as const;
    } else {
      // Stage 5f: an external transfer's destination controls (TR-3/TR-4) — this client's allowlist only, never a typed
      // number; caller ID is the number the customer dialled; the client's outside-leg bounds and the ledger's headroom.
      // The dial itself waits for the caller's hold to be proven (`dialOutside`), which checks them all again.
      destination = await destinationOf(tx, target.destinationId, interaction.clientId);
      const refusal = await outsideRefusal(tx, interaction.id, interaction.clientId, destination);
      if (refusal) {
        await d.event("consult.external_refused", { destinationId: target.destinationId, reason: refusal, agentSessionId: session.id }, scope);
        return { status: "refused", reason: outsideReason(refusal) } as const;
      }
    }
    const note = args.note?.trim().slice(0, CONSULT_NOTE_MAX) || null;
    // Review C2: the colleague is asked only once the caller's hold is CONFIRMED. A hold already confirmed is used as it
    // is; one still settling is waited on; none — or one that failed, the way `holdCall` re-asks (review E3 B2) — is
    // asked for now. Until its read-back confirms it the consult is `holding` and nobody is offered anything; a hold
    // that never confirms fails it (`hold-failed`). This driver's consult hold may also have to mute (the spike's
    // fallback), which a plain hold did not do: then it is asked again, with the mute. Stage 5f: an outside number is
    // dialled at that same point, never before — an outside party never hears a caller not yet proven held.
    const standing = await holdStanding(d, interaction.id);
    const hold = standing.state === "none" || consultHoldMutes() ? await holdCommand(d, scope, customer.leg.id, customer.room.id, true, null, "consult") : null;
    const state = standing.state === "confirmed" && !hold ? "offered" : "holding";
    // TX-10's owner is about two agents on one call; an outside party never owns it.
    if (!interaction.ownerUserId && !destination) await tx.update(interactions).set({ ownerUserId: session.userId }).where(eq(interactions.id, interaction.id));
    // Stage 5f: an outside consult is bounded by the destination's own cap too, if that is shorter than TX-9's 300 s.
    const maxSeconds = destination ? Math.min(CONSULT_MAX_SECONDS, destination.maxMinutes * 60) : CONSULT_MAX_SECONDS;
    const id = newId("csl"), at = await clock(d);
    const [row] = await tx.insert(consults).values({ id, ...scope, fromUserId: session.userId, fromAgentSessionId: session.id, fromLegId: mine.leg.id,
      targetKind: target.kind, targetUserId: target.kind === "agent" ? target.userId : null, destinationId: destination?.id ?? null, note, state,
      holdOperationId: hold?.operationId ?? standing.operationId, maxSeconds, initiatedAt: at }).returning();
    await d.event("consult.initiated", { consultId: id, targetKind: target.kind, targetUserId: target.kind === "agent" ? target.userId : null,
      ...(destination ? { destinationId: destination.id, destinationLabel: destination.label } : {}), note, fromAgentSessionId: session.id, fromLegId: mine.leg.id,
      holdCommandId: hold?.commandId ?? null, holdWas: standing.state, state, setupTimeoutSeconds: CONSULT_SETUP_SECONDS,
      alertingTimeoutSeconds: CONSULT_ALERTING_SECONDS, maxSeconds },
      { ...scope, routingGeneration: interaction.routingGeneration, agentSessionGeneration: session.generation });
    if (destination && state === "offered") await dialOutside(d, row);
    await recheckSupervisions(d, interaction.id, "consult.initiated");
    return { status: "accepted", consultId: id } as const;
  });
}

/** Stage 5f: why an outside number cannot be dialled for this call now — or null. The external transfer's own checks. */
async function outsideRefusal(tx: Decision["tx"], interactionId: string, clientId: string, destination: Destination | null) {
  if (!destination) return "destination" as const;
  const from = await callerIdOf(tx, interactionId, clientId);
  if (!from) return "caller-id" as const;
  return externalCapacity(tx, clientId, destination, from);
}

/**
 * Stage 5f: the outside number is dialled — the caller's hold is proven (in the ask's own decision, or the one that
 * settled the hold). The same `originateExternal` as a blind external transfer: its leg pre-admitted to the caller's
 * room, its reservations held, one `generative-chargeable` command the fence re-checks and sends once. Unlike a
 * transfer's (C0 A1), it is sent while the agent is still in the room: talking to the outside party is the point.
 * Anything that no longer allows the dial (the destination archived, the cap filled meanwhile) fails the consult
 * `setup` — the caller stays held and the agent resumes.
 */
async function dialOutside(d: Decision, c: Consult): Promise<void> {
  const scope = scopeOf(c);
  const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, c.interactionId)).for("update");
  const customer = interaction?.state === "live" ? await liveCustomer(d, c.interactionId) : undefined;
  const destination = await destinationOf(d.tx, c.destinationId!, c.clientId);
  const refusal = customer ? await outsideRefusal(d.tx, c.interactionId, c.clientId, destination) : "call-ended";
  if (refusal || !customer || !destination) {
    await failConsult(d, c, "setup", { refusedBy: refusal });
    // 5f review M4: as at the ask — no rate is looked up in the background, never in this decision.
    if (refusal === "rate_unavailable") void destinationCountryOf(db, c.destinationId!, c.clientId).then(country => warmTerminationRate(driverConfig().id, country), () => {});
    return;
  }
  const from = (await callerIdOf(d.tx, c.interactionId, c.clientId))!;
  const leg = await originateExternal(d, scope, { mediaSessionId: customer.room.id, routingGeneration: interaction.routingGeneration, for: { consultId: c.id },
    destination, from, maxSeconds: destination.maxMinutes * 60 });
  await d.tx.update(consults).set({ targetLegId: leg.legId, originateCommandId: leg.commandId }).where(eq(consults.id, c.id));
  await d.event("consult.dialled", { consultId: c.id, destinationId: destination.id, externalLegId: leg.legId, originateCommandId: leg.commandId,
    maxSeconds: destination.maxMinutes * 60 }, scope);
}

/**
 * Review C2: the hold an ask is waiting on settled (`onHoldRead`, `onHoldObserved`, or the sweep). Confirmed → the ask
 * goes out (`offered`; TX-4's clock starts now); failed, superseded or never confirmed → `failed` (`hold-failed`): the
 * colleague is never asked, and the originator is told the caller couldn't be put on hold.
 */
export async function settleHoldingConsult(d: Decision, interactionId: string): Promise<void> {
  const c = await openConsult(d, interactionId);
  if (!c || c.state !== "holding") return;
  const [op] = c.holdOperationId ? await d.tx.select({ state: operations.state }).from(operations).where(eq(operations.id, c.holdOperationId)) : [];
  const [late] = await d.tx.execute<{ yes: boolean }>(sql`SELECT ${c.initiatedAt.toISOString()}::timestamptz
    + ${CONSULT_HOLD_CONFIRM_SECONDS} * interval '1 second' <= clock_timestamp() AS yes`);
  if (op?.state === "effected") {
    const at = await clock(d);
    const [offered] = await d.tx.update(consults).set({ state: "offered", initiatedAt: at }).where(eq(consults.id, c.id)).returning();
    await d.event("consult.hold_confirmed", { consultId: c.id, holdOperationId: c.holdOperationId, holdSeconds: seconds(c.initiatedAt, at) }, scopeOf(c));
    // Stage 5f: the outside number is dialled now that the caller is proven held.
    if (c.targetKind === "external") await dialOutside(d, offered);
  } else if (!op || op.state === "failed" || op.state === "cancelled" || late.yes) {
    await failConsult(d, c, "hold-failed", { holdOperationState: op?.state ?? null });
  }
}

/** TX-4's alerting point: the colleague's console was just handed the ask (its offers poll). A timing fact, as for a transfer. */
export async function noteConsultAlerting(userId: string, interactionIds: string[]): Promise<void> {
  if (!interactionIds.length) return;
  await db.execute(sql`UPDATE consults SET alerted_at = clock_timestamp()
    WHERE interaction_id IN (${sql.join(interactionIds.map(id => sql`${id}`), sql`, `)}) AND target_user_id = ${userId}
      AND state = 'offered' AND alerted_at IS NULL AND initiated_at + ${CONSULT_SETUP_SECONDS} * interval '1 second' > clock_timestamp()`);
}

// ---------------------------------------------------------------- the colleague's accept and join; a re-attach

/**
 * The consult siblings of `transferAdmitsAccept` / `transferAdmitsJoin`, read-only: may THIS session take this call
 * although another agent is admitted to it? `target` — the colleague asked, inside her timers (accept), or the session
 * that accepted (join); `reattach` — the originator whose line dropped, inside her window, with no admitted leg;
 * `deny` — a consult is open and this is neither; null — no consult: the one-agent rules decide.
 */
export async function consultEntry(d: Decision, interactionId: string, userId: string, agentSessionId: string, phase: "accept" | "join"): Promise<"target" | "reattach" | "deny" | null> {
  const [c] = await d.tx.select().from(consults).where(and(eq(consults.interactionId, interactionId), inArray(consults.state, [...OPEN])));
  if (!c) return null;
  if (c.targetUserId === userId && (c.state === "offered" || c.state === "accepted")) {
    if (phase === "join") return c.state === "accepted" && c.targetAgentSessionId === agentSessionId ? "target" : "deny";
    if (c.state === "accepted") return c.targetAgentSessionId === agentSessionId ? "target" : "deny";
    const [live] = await d.tx.execute<{ ok: boolean }>(sql`SELECT (CASE WHEN alerted_at IS NULL
      THEN initiated_at + ${CONSULT_SETUP_SECONDS} * interval '1 second' > clock_timestamp()
      ELSE alerted_at + ${CONSULT_ALERTING_SECONDS} * interval '1 second' > clock_timestamp() END) AS ok FROM consults WHERE id = ${c.id}`);
    return live?.ok === true ? "target" : "deny";
  }
  if (c.fromUserId === userId && (c.state === "connected" || c.state === "conferenced")) {
    const [row] = await d.tx.execute<{ ok: boolean }>(sql`SELECT ${consultReattachSql(interactionId, userId)}
      AND NOT EXISTS (SELECT 1 FROM admissions a JOIN legs l ON l.id = a.leg_id JOIN agent_sessions s ON s.id = l.agent_session_id
        WHERE a.interaction_id = ${interactionId} AND a.role = 'agent' AND a.state = 'admitted' AND s.user_id = ${userId}) AS ok`);
    return row.ok === true ? "reattach" : "deny";
  }
  return "deny";
}
/** With another agent admitted by design, the room is still taken while a withdrawn agent has not left, or an outside party is in. */
export async function roomTakenBesidesAgents(d: Decision, mediaSessionId: string): Promise<boolean> {
  if (await agentStillDeparting(d, mediaSessionId)) return true;
  const [external] = await d.tx.execute<{ present: boolean }>(sql`SELECT ${externalPresentSql(mediaSessionId)} AS present`);
  return external.present === true;
}
/** Called from the accept decision once every other check passed: the colleague's accept (TX-4: alerting stops). */
export async function noteConsultAccepted(d: Decision, interactionId: string, userId: string, agentSessionId: string): Promise<void> {
  const c = await openConsult(d, interactionId);
  if (!c || c.targetUserId !== userId || c.state !== "offered") return;
  const at = await clock(d);
  const [row] = await d.tx.update(consults).set({ state: "accepted", acceptedAt: at, targetAgentSessionId: agentSessionId, alertedAt: c.alertedAt ?? at })
    .where(eq(consults.id, c.id)).returning();
  await d.event("consult.accepted", { consultId: c.id, agentSessionId, setupSeconds: seconds(row.initiatedAt, row.alertedAt),
    alertingSeconds: seconds(row.alertedAt, at), alertingPointBy: c.alertedAt ? "offer-delivered" : "accept" }, scopeOf(c));
  await recheckSupervisions(d, interactionId, "consult.accepted");
}

/** The colleague declines (`declineOffer`), or her console hands back an accept whose join never connected
 * (`releaseAccept`): TX-11 — the consult fails, the caller stays on the originator's hold. Never a miss. */
export async function declineConsult(d: Decision, interactionId: string, userId: string, cause: "refused" | "connect" = "refused"): Promise<boolean> {
  const c = await openConsult(d, interactionId);
  if (!c || c.targetUserId !== userId || (c.state !== "offered" && c.state !== "accepted")) return false;
  await failConsult(d, c, c.state === "accepted" && cause === "connect" ? "connect" : cause);
  return true;
}

/** The caller is on the consult's hold: an agent's join must not lift it (`onAgentJoined`). */
export async function consultHoldsCaller(d: Decision, interactionId: string): Promise<boolean> {
  const [c] = await d.tx.select({ state: consults.state }).from(consults).where(and(eq(consults.interactionId, interactionId),
    inArray(consults.state, ["holding", "offered", "accepted", "connected"])));
  return !!c;
}

/** An agent's join was confirmed (`effectJoin`): the colleague is in — the consult is connected — or the originator is back. */
export async function onConsultJoined(d: Decision, interactionId: string, who: { userId: string; agentSessionId: string } | null, legId: string,
  causedByObservationId: string | null): Promise<void> {
  if (!who) return;
  const c = await openConsult(d, interactionId);
  if (!c) return;
  const scope = { ...scopeOf(c), ...(causedByObservationId ? { causedByObservationId } : {}) };
  if (c.state === "accepted" && c.targetUserId === who.userId) {
    const at = await clock(d);
    await d.tx.update(consults).set({ state: "connected", connectedAt: at, targetLegId: legId }).where(eq(consults.id, c.id));
    await d.event("consult.connected", { consultId: c.id, legId, connectSeconds: seconds(c.acceptedAt, at) }, scope);
    await recheckSupervisions(d, interactionId, "consult.connected");
  } else if ((c.state === "connected" || c.state === "conferenced") && c.fromUserId === who.userId && c.ownerLostAt) {
    await d.tx.update(consults).set({ fromLegId: legId, fromAgentSessionId: who.agentSessionId, ownerLostAt: null }).where(eq(consults.id, c.id));
    await d.event("consult.originator_returned", { consultId: c.id, legId, previousLegId: c.fromLegId, lostSeconds: seconds(c.ownerLostAt, await clock(d)) }, scope);
  }
}

/**
 * An agent's member left, or her session was superseded, with the call live (`onAgentLeft`, `supersedeAgentLegs`;
 * her admission already withdrawn). True when the consult decided what follows, so the caller is neither held again
 * nor re-queued: the colleague lost → the consult fails (TX-11, the caller stays on A's hold) or the three-way ends
 * with A; the originator lost with the colleague still in the room → she keeps the 45 s re-attach window (the sweep
 * passes the call on after it). The originator lost before the colleague joined → the ask is withdrawn and false: the
 * caller takes the lost-agent path, as before consult existed.
 */
export async function consultOnAgentLost(d: Decision, scope: Scope, legId: string | null, causedByObservationId: string | null): Promise<boolean> {
  if (!legId) return false;
  const c = await openConsult(d, scope.interactionId);
  if (!c) {
    // A call a consult made two agents' (it has an owner) whose last agent is now gone: the same fallback, ownership cleared.
    const [i] = await d.tx.select({ owner: interactions.ownerUserId }).from(interactions).where(eq(interactions.id, scope.interactionId));
    return i?.owner ? fallBackIfEmpty(d, scope, causedByObservationId) : false;
  }
  const caused = causedByObservationId ? { ...scope, causedByObservationId } : scope;
  if (legId === c.targetLegId) {
    if (c.state === "connected") { await failConsult(d, c, "target-left", { by: "lost" }); return true; }
    if (c.state === "conferenced") { await endThreeWay(d, c, c.targetUserId!, "lost"); return true; }
    return false;
  }
  // Her leg went before its join was applied (the ask accepted, the consult not yet connected): it never connected.
  const [leg] = await d.tx.select({ agentSessionId: legs.agentSessionId }).from(legs).where(eq(legs.id, legId));
  if (c.state === "accepted" && leg?.agentSessionId && leg.agentSessionId === c.targetAgentSessionId) {
    await failConsult(d, c, "connect", { by: "lost" });
    return true;
  }
  if (legId !== c.fromLegId) return false;
  if (c.state === "holding" || c.state === "offered" || c.state === "accepted") {
    await releaseTarget(d, c, "originator-lost");
    await close(d, c, "cancelled", "originator-lost");
    return false;
  }
  // 5f review I1: in a three-way the caller is talking to the outside party — her drop leaves them together (as her Leave
  // would): the hand-over, not the stranger's call ended and the caller re-queued. While only consulting (the caller
  // held, she the one talking), default 1 stands: C1's fallback below ends the outside leg.
  if (c.targetKind === "external" && c.state === "conferenced") { await handOverOutside(d, c, "three-way-ended", c.fromUserId); return true; }
  // Review C1: nobody left with the caller (the colleague gone too) — the single-agent fallback, here.
  if (await fallBackIfEmpty(d, scope, causedByObservationId)) return true;
  const at = await clock(d);
  if (!c.ownerLostAt) await d.tx.update(consults).set({ ownerLostAt: at }).where(eq(consults.id, c.id));
  await d.event("consult.owner_lost", { consultId: c.id, legId, phase: c.state, reattachWindowSeconds: OWNER_REATTACH_SECONDS,
    reattachDeadline: new Date((c.ownerLostAt ?? at).getTime() + OWNER_REATTACH_SECONDS * 1000).toISOString() }, caused);
  return true;
}

// ---------------------------------------------------------------- stage 5f: the outside leg's own facts

/** The outside consult that dialled this leg (`transfer.ts` asks when no transfer owns it). */
async function consultOfOutsideLeg(d: Decision, legId: string): Promise<Consult | undefined> {
  const [c] = await d.tx.select().from(consults).where(and(eq(consults.targetLegId, legId), eq(consults.targetKind, "external"))).for("update");
  return c;
}
/** TX-4's alerting point for an outside consult: its endpoint is ringing — never after the setup timer ran out (the sweep's). */
export async function onOutsideConsultRinging(d: Decision, legId: string, causedByObservationId: string): Promise<void> {
  const c = await consultOfOutsideLeg(d, legId);
  if (!c || c.state !== "offered" || c.alertedAt) return;
  const [row] = await d.tx.execute<{ at: Date; ok: boolean }>(sql`SELECT clock_timestamp() AS at,
    ${c.initiatedAt.toISOString()}::timestamptz + ${CONSULT_SETUP_SECONDS} * interval '1 second' > clock_timestamp() AS ok`);
  if (!row.ok) return;
  await d.tx.update(consults).set({ alertedAt: new Date(row.at) }).where(eq(consults.id, c.id));
  await d.event("consult.alerting", { consultId: c.id, externalLegId: legId, setupSeconds: seconds(c.initiatedAt, new Date(row.at)) },
    { ...scopeOf(c), causedByObservationId });
}
/** The outside party answered — for a participant, its confirmed join: the consult is connected. The caller stays held. */
export async function onOutsideConsultJoined(d: Decision, legId: string, causedByObservationId: string | null): Promise<void> {
  const c = await consultOfOutsideLeg(d, legId);
  if (!c || c.state !== "offered") return;
  const at = await clock(d);
  await d.tx.update(consults).set({ state: "connected", connectedAt: at, alertedAt: c.alertedAt ?? at }).where(eq(consults.id, c.id));
  await d.event("consult.connected", { consultId: c.id, legId, connectSeconds: seconds(c.initiatedAt, at), alertingPointBy: c.alertedAt ? "external-ringing" : "answer" },
    { ...scopeOf(c), ...(causedByObservationId ? { causedByObservationId } : {}) });
  await recheckSupervisions(d, c.interactionId, "consult.connected");
}
/**
 * The outside leg left the room or ended. Before it answered: busy → `refused`, the provider's no-answer → `no-answer`,
 * anything else by whether it rang — and, as tw-callee found for transfers (Twilio posted a busy leg's leave 75 ms before
 * `busy`), a leave with no status decides nothing; the final status does, the timers the backstop. While consulting:
 * TX-11 — it fails `target-left`, the caller stays held and the agent resumes. In a three-way: the agent keeps the
 * caller (who is already unheld). After a hand-over the transfer owns the leg (TX-2), and this is never asked.
 */
export async function onOutsideConsultGone(d: Decision, legId: string, causedByObservationId: string | null, callStatus: string | null): Promise<void> {
  const c = await consultOfOutsideLeg(d, legId);
  if (!c) return;
  // 5f review M2: Back to caller ended this leg first; now that its end is seen, the caller is unheld.
  if (c.state === "cancelled") return unholdAfterOutside(d, c, "leg-end");
  // 5f review M1: a leave the room's end caused (the caller hung up) is not the outside party leaving — the call's end
  // closes the consult as D1's `caller-hung-up`.
  const customer = await liveCustomer(d, c.interactionId);
  if (!customer || await roomEnding(d, customer.room.id, customer.leg.id)) return;
  const detail = { providerStatus: callStatus, ...(causedByObservationId ? { causedByObservationId } : {}) };
  if (c.state === "offered") {
    if (callStatus === null) return;
    return failConsult(d, c, callStatus === "busy" ? "refused" : callStatus === "no-answer" ? "no-answer" : c.alertedAt ? "no-answer" : "setup", detail);
  }
  if (c.state === "connected") return failConsult(d, c, "target-left", detail);
  if (c.state !== "conferenced") return;
  await releaseTarget(d, c, "left-three-way");
  await close(d, c, "completed", "three-way-ended");
  await fallBackIfEmpty(d, scopeOf(c), causedByObservationId);
}

// ---------------------------------------------------------------- the originator's keys

async function originatorAct(owner: EngineLease, args: Agent & { consultId: string },
  work: (d: Decision, c: Consult, mine: NonNullable<Awaited<ReturnType<typeof myAdmission>>>) => Promise<ConsultActionResult>): Promise<ConsultActionResult> {
  return decide(owner, async d => {
    const session = await currentSession(d, args);
    if (!session) return { status: "refused", reason: "stale_session" } as const;
    const [c] = await d.tx.select().from(consults).where(eq(consults.id, args.consultId)).for("update");
    if (!c || c.tenantId !== session.tenantId || c.fromUserId !== session.userId) return { status: "refused", reason: "not_your_consult" } as const;
    const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, c.interactionId)).for("update");
    if (!(OPEN as readonly string[]).includes(c.state) || interaction?.state !== "live") return { status: "refused", reason: "consult_closed" } as const;
    const mine = await myAdmission(d, c.interactionId, session.id, interaction.routingGeneration);
    if (!mine || mine.leg.id !== c.fromLegId) return { status: "refused", reason: "not_your_consult" } as const;
    return work(d, c, mine);
  });
}
async function colleagueInRoom(d: Decision, c: Consult): Promise<boolean> {
  if (c.state !== "connected" || !c.targetLegId) return false;
  // Stage 5f: the outside party answered (connected) and is still admitted to the room.
  if (c.targetKind === "external") return (await d.tx.select({ id: admissions.id }).from(admissions).where(and(eq(admissions.legId, c.targetLegId),
    eq(admissions.role, "external"), eq(admissions.state, "admitted")))).length > 0;
  return (await admittedAgents(d, c.interactionId)).some(a => a.legId === c.targetLegId);
}

/** Hand over: the originator's leg ends, the caller is unheld with the colleague, who owns the call. */
async function handOver(d: Decision, c: Consult): Promise<void> {
  const scope = scopeOf(c);
  await releaseLeg(d, scope, c.fromLegId, "handed-over");
  const unholdCommandId = await unholdCaller(d, scope);
  await passOwnership(d, c, c.targetUserId!, "handed-over");
  await close(d, c, "completed", "handed-over", { targetTookAt: await clock(d) });
  // TX-12: reports and attribution read one vocabulary for every hand-over; call detail and the recording's flag name both.
  const [names] = await d.tx.execute<{ from_name: string; to_name: string }>(sql`SELECT
    (SELECT COALESCE(NULLIF(name, ''), email) FROM users WHERE id = ${c.fromUserId}) AS from_name,
    (SELECT COALESCE(NULLIF(name, ''), email) FROM users WHERE id = ${c.targetUserId}) AS to_name`);
  await d.event("transfer.completed", { kind: "warm", consultId: c.id, fromUserId: c.fromUserId, targetUserId: c.targetUserId, fromName: names.from_name,
    toName: names.to_name, fromLegId: c.fromLegId, targetLegId: c.targetLegId, unholdCommandId, consultSeconds: seconds(c.connectedAt, await clock(d)) }, scope);
  await fallBackIfEmpty(d, scope, null);
}
/**
 * Stage 5f: Hand over to the outside party — or the agent leaving a three-way with it — is today's anchored external
 * transfer (TX-8), already connected: the agent's leg ends (her wrap-up), the caller is unheld if a hold stands, and a
 * `completed` `external-anchored` transfer is written over the leg the consult dialled, timed from its answer, with the
 * destination's cap. From here `transfer.ts` owns it unchanged: TX-1 (the caller hanging up ends the leg), TX-2 (the
 * outside party leaving rescues the caller) and the cap on the engine clock. Nobody owns the call (an outside party is
 * no agent); a lead's monitoring ends, as on any external-anchored transfer (plan 04 §7).
 */
async function handOverOutside(d: Decision, c: Consult, closeReason: "handed-over" | "three-way-ended", leftByUserId: string | null = null): Promise<void> {
  const scope = scopeOf(c);
  await releaseLeg(d, scope, c.fromLegId, closeReason === "three-way-ended" ? "left-three-way" : "handed-over");
  const customer = await liveCustomer(d, c.interactionId);
  const unholdCommandId = customer && await holdLatestIsHold(d, c.interactionId)
    ? (await holdCommand(d, scope, customer.leg.id, customer.room.id, false, null)).commandId : null;
  const at = await clock(d);
  const [interaction] = await d.tx.update(interactions).set({ ownerUserId: null }).where(eq(interactions.id, c.interactionId)).returning();
  await close(d, c, "completed", closeReason, { targetTookAt: at, ...(leftByUserId ? { leftByUserId } : {}) }, { external: true });
  const [dial] = await d.tx.execute<{ max_seconds: number; label: string; from_name: string }>(sql`SELECT (oc.desired_effect->>'maxSeconds')::int AS max_seconds,
    (SELECT label FROM transfer_destinations WHERE id = ${c.destinationId}) AS label,
    (SELECT COALESCE(NULLIF(name, ''), email) FROM users WHERE id = ${c.fromUserId}) AS from_name FROM commands oc WHERE oc.id = ${c.originateCommandId}`);
  const [origin] = await d.tx.select({ id: queueVisits.id }).from(queueVisits).where(eq(queueVisits.interactionId, c.interactionId))
    .orderBy(desc(queueVisits.createdAt), desc(queueVisits.enteredAt)).limit(1);
  const id = newId("trf");
  await d.tx.insert(transfers).values({ id, ...scope, kind: EXTERNAL_KIND, fromUserId: c.fromUserId, fromAgentSessionId: c.fromAgentSessionId,
    fromLegId: c.fromLegId, originVisitId: origin?.id ?? null, note: c.note, state: "completed", routingGeneration: interaction.routingGeneration,
    initiatedAt: at, alertedAt: c.alertedAt ?? c.connectedAt, acceptedAt: c.connectedAt, resolvedAt: at, reservationUntil: at,
    destinationId: c.destinationId, externalLegId: c.targetLegId, originateCommandId: c.originateCommandId, maxSeconds: dial.max_seconds, consultId: c.id });
  await d.event("transfer.completed", { transferId: id, kind: EXTERNAL_KIND, warm: true, consultId: c.id, fromUserId: c.fromUserId, fromName: dial.from_name,
    destinationId: c.destinationId, destinationLabel: dial.label, externalLegId: c.targetLegId, fromLegId: c.fromLegId, unholdCommandId,
    consultSeconds: seconds(c.connectedAt, at), maxSeconds: dial.max_seconds }, scope);
}
export async function completeConsult(owner: EngineLease, args: Agent & { consultId: string }): Promise<ConsultActionResult> {
  return originatorAct(owner, args, async (d, c) => {
    if (c.state === "conferenced") return { status: "refused", reason: "consult_closed" };
    if (!(await colleagueInRoom(d, c))) return { status: "refused", reason: "not_connected" };
    if (c.targetKind === "external") await handOverOutside(d, c, "handed-over");
    else await handOver(d, c);
    return { status: "ok" };
  });
}
export async function conferenceConsult(owner: EngineLease, args: Agent & { consultId: string }): Promise<ConsultActionResult> {
  return originatorAct(owner, args, async (d, c) => {
    if (c.state === "conferenced") return { status: "refused", reason: "consult_closed" };
    if (!(await colleagueInRoom(d, c))) return { status: "refused", reason: "not_connected" };
    const at = await clock(d);
    await d.tx.update(consults).set({ state: "conferenced", conferencedAt: at, targetTookAt: at }).where(eq(consults.id, c.id));
    const unholdCommandId = await unholdCaller(d, scopeOf(c));
    await d.event("consult.conferenced", { consultId: c.id, unholdCommandId, consultSeconds: seconds(c.connectedAt, at) }, scopeOf(c));
    // TX-10: the customer plus two — a lead barging in is a party, so a three-way drops her back to listening.
    await recheckSupervisions(d, c.interactionId, "consult.conferenced", { threeWay: true });
    return { status: "ok" };
  });
}
/** Back to caller (and the 300 s bound): the colleague's side ends, the caller is unheld with the originator. */
async function backToCaller(d: Decision, c: Consult, reason: "back-to-caller" | "max-seconds"): Promise<void> {
  const { outsideMayBeLive } = await releaseTarget(d, c, reason);
  // 5f review M2: an outside leg that may still be in the room is ended FIRST — the caller is unheld once its end is seen
  // (`onOutsideConsultGone`), or after `OUTSIDE_END_WAIT_SECONDS` if it never is (`sweepConsults`) — so an outside party
  // answering in that moment never hears the caller. Nothing else is ordered between the two: they are different legs.
  if (outsideMayBeLive) await d.event("consult.unhold_after_leg_end", { consultId: c.id, legId: c.targetLegId, waitSeconds: OUTSIDE_END_WAIT_SECONDS }, scopeOf(c));
  else await unholdCaller(d, scopeOf(c));
  await close(d, c, "cancelled", reason);
  await fallBackIfEmpty(d, scopeOf(c), null);
}
/** 5f review M2: how long Back to caller waits for the outside leg's end before unholding the caller anyway. */
export const OUTSIDE_END_WAIT_SECONDS = 10;
const unholdWaitingSql = (consultIdColumn: unknown, interactionColumn: unknown) => sql`(EXISTS (SELECT 1 FROM call_events ce WHERE ce.interaction_id = ${interactionColumn}
    AND ce.type = 'consult.unhold_after_leg_end' AND ce.payload->>'consultId' = ${consultIdColumn})
  AND NOT EXISTS (SELECT 1 FROM call_events ce WHERE ce.interaction_id = ${interactionColumn} AND ce.type = 'consult.caller_unheld'
    AND ce.payload->>'consultId' = ${consultIdColumn}))`;
/** The unhold Back to caller held back: now (the outside leg's end seen, or its wait over). Once. */
async function unholdAfterOutside(d: Decision, c: Consult, after: "leg-end" | "leg-end-not-seen"): Promise<void> {
  const [row] = await d.tx.execute<{ waiting: boolean }>(sql`SELECT ${unholdWaitingSql(c.id, c.interactionId)} AS waiting`);
  if (!row.waiting) return;
  const unholdCommandId = await unholdCaller(d, scopeOf(c));
  await d.event("consult.caller_unheld", { consultId: c.id, after, unholdCommandId }, scopeOf(c));
}
export async function cancelConsult(owner: EngineLease, args: Agent & { consultId: string }): Promise<ConsultActionResult> {
  return originatorAct(owner, args, async (d, c) => {
    if (c.state === "conferenced") return { status: "refused", reason: "consult_closed" };
    await backToCaller(d, c, "back-to-caller");
    return { status: "ok" };
  });
}

/** A three-way loses one of its agents: the other keeps the call (and owns it if the leaver did). */
async function endThreeWay(d: Decision, c: Consult, leaverUserId: string, how: "left" | "lost"): Promise<void> {
  const scope = scopeOf(c);
  const leaverLeg = leaverUserId === c.fromUserId ? c.fromLegId : c.targetLegId!;
  const other = leaverUserId === c.fromUserId ? c.targetUserId! : c.fromUserId;
  if (how === "left") await releaseLeg(d, scope, leaverLeg, "left-three-way");
  else await d.event("consult.agent_released", { legId: leaverLeg, why: "lost-three-way", wrapUp: false, terminateCommandId: null }, scope);
  await close(d, c, "completed", "three-way-ended", { leftByUserId: leaverUserId });
  // The other keeps the call — only if she is with the caller (review C1: never an owner who is not on it); else the fallback.
  if (await agentWithCaller(d, c.interactionId)) {
    const [i] = await d.tx.select({ owner: interactions.ownerUserId }).from(interactions).where(eq(interactions.id, c.interactionId));
    if (!i?.owner || i.owner === leaverUserId) await passOwnership(d, c, other, how === "left" ? "owner-left" : "owner-lost");
  } else await fallBackIfEmpty(d, scope, null);
}

/**
 * Ruling I1 (review 5c): the owner's line is down with the colleague in the room, and the colleague takes the caller —
 * she owns the call, the caller is unheld with her, the call goes on. The originator's dropped leg can no longer
 * re-attach (or hang anyone up). Only inside the owner's window; after it the sweep passes the call to her anyway.
 */
export async function takeCaller(owner: EngineLease, args: Agent & { consultId: string }): Promise<ConsultActionResult> {
  return decide(owner, async d => {
    const session = await currentSession(d, args);
    if (!session) return { status: "refused", reason: "stale_session" } as const;
    const [c] = await d.tx.select().from(consults).where(eq(consults.id, args.consultId)).for("update");
    if (!c || c.tenantId !== session.tenantId || c.targetUserId !== session.userId) return { status: "refused", reason: "not_your_consult" } as const;
    const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, c.interactionId)).for("update");
    if ((c.state !== "connected" && c.state !== "conferenced") || !c.ownerLostAt || interaction?.state !== "live")
      return { status: "refused", reason: "consult_closed" } as const;
    const mine = await myAdmission(d, c.interactionId, session.id, interaction.routingGeneration);
    if (!mine || mine.leg.id !== c.targetLegId) return { status: "refused", reason: "not_connected" } as const;
    const scope = scopeOf(c), at = await clock(d);
    await d.event("consult.agent_released", { legId: c.fromLegId, why: "taken-over", wrapUp: false, terminateCommandId: null }, scope);
    await passOwnership(d, c, session.userId, "taken-over");
    const unholdCommandId = await unholdCaller(d, scope);
    await close(d, c, "completed", "taken-over", { targetTookAt: at });
    await d.event("consult.taken_over", { consultId: c.id, byUserId: session.userId, unholdCommandId, ownerLostSeconds: seconds(c.ownerLostAt, at) }, scope);
    return { status: "ok" } as const;
  });
}

/**
 * Hang up / Leave call with another agent on the call (`hangUp` routes here). Inside the caller's decision; the
 * session and its admission are the caller's to have checked.
 */
export async function leaveInDecision(d: Decision, interactionId: string, me: { userId: string; legId: string }): Promise<LeaveResult> {
  const c = await openConsult(d, interactionId);
  // Stage 5f: with an outside party on the line, the agent's Leave (or Hang up) hands the caller over to it — while
  // consulting, as a colleague consult's does, and from a three-way. While it still rings there is nobody to leave the
  // caller with: not shared (Hang up then ends the call, and calls the dial off with it).
  if (c?.targetKind === "external") {
    if (me.legId !== c.fromLegId || (c.state !== "connected" && c.state !== "conferenced")) return { status: "refused", reason: "not_shared" };
    if (c.state === "connected" && !(await colleagueInRoom(d, c))) return { status: "refused", reason: "not_shared" };
    await handOverOutside(d, c, c.state === "conferenced" ? "three-way-ended" : "handed-over", c.state === "conferenced" ? me.userId : null);
    return { status: "left" };
  }
  const others = (await admittedAgents(d, interactionId)).filter(a => a.legId !== me.legId);
  // Ruling I1: the colleague may always Leave while the owner's line is down — the caller then falls back (C1) under
  // the owner's re-attach window. Otherwise Leave needs another agent on the call.
  if (!c || (!others.length && !(c.ownerLostAt && me.legId === c.targetLegId))) return { status: "refused", reason: "not_shared" };
  if (c.state === "connected" && me.legId === c.fromLegId) await handOver(d, c);
  else if (c.state === "connected" && me.legId === c.targetLegId) await failConsult(d, c, "target-left", { by: "leave" });
  else if (c.state === "conferenced" && (me.legId === c.fromLegId || me.legId === c.targetLegId)) await endThreeWay(d, c, me.userId, "left");
  else return { status: "refused", reason: "not_shared" };
  return { status: "left" };
}
export async function leaveCall(owner: EngineLease, args: Agent & { interactionId: string }): Promise<LeaveResult> {
  return decide(owner, async d => {
    const session = await currentSession(d, args);
    if (!session) return { status: "refused", reason: "stale_session" } as const;
    const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, args.interactionId)).for("update");
    if (!interaction || interaction.tenantId !== session.tenantId || interaction.state !== "live") return { status: "refused", reason: "not_on_call" } as const;
    const mine = await myAdmission(d, interaction.id, session.id, interaction.routingGeneration);
    if (!mine) return { status: "refused", reason: "not_on_call" } as const;
    return leaveInDecision(d, interaction.id, { userId: session.userId, legId: mine.leg.id });
  });
}

// ---------------------------------------------------------------- the call ends, the hold cap, the sweep

/** The contact ended (`onInteractionClosed`, decision D1): an open consult ends with it. Its legs end with the room. */
export async function cancelConsultsAtEnd(d: Decision, scope: Scope, reason: "caller-hung-up" | "call-ended" = "caller-hung-up"): Promise<void> {
  const c = await openConsult(d, scope.interactionId);
  if (!c) return;
  await releaseTarget(d, c, reason, reason === "call-ended");
  await close(d, c, "cancelled", reason);
}
/** The hold cap takes the call (`capHold`): an open consult is cancelled; the cap withdraws and ends every agent itself. */
export async function cancelConsultForHoldCap(d: Decision, scope: Scope): Promise<void> {
  const c = await openConsult(d, scope.interactionId);
  if (!c) return;
  // Stage 5f: the outside party is not left in a room the cap is taking the caller from.
  if (c.targetKind === "external") await releaseTarget(d, c, "hold-cap");
  if (c.targetAgentSessionId) await d.tx.update(joinTokens).set({ usedAt: sql`clock_timestamp()` }).where(and(eq(joinTokens.agentSessionId, c.targetAgentSessionId),
    eq(joinTokens.interactionId, c.interactionId), sql`${joinTokens.usedAt} IS NULL`));
  await close(d, c, "cancelled", "hold-cap");
}
/** `hangUp` asks: is the other agent on the call only the colleague an ask is still joining (not yet in the room)? */
export async function consultStillJoining(d: Decision, interactionId: string): Promise<boolean> {
  const [c] = await d.tx.select({ state: consults.state }).from(consults).where(and(eq(consults.interactionId, interactionId), eq(consults.state, "accepted")));
  return !!c;
}
/** `transferCall` and `holdCall` ask: is a consult open on this call? */
export async function consultOpen(d: Decision, interactionId: string): Promise<boolean> {
  return !!(await openConsult(d, interactionId));
}
/** `hangUp` asks: did a consult decision let this session's leg go? Its Hang up must not end the caller's call. */
export async function consultReleasedAway(d: Decision, legIds: string[]): Promise<boolean> {
  if (!legIds.length) return false;
  const [row] = await d.tx.execute(sql`SELECT 1 FROM call_events WHERE type = 'consult.agent_released'
    AND payload->>'legId' IN (${sql.join(legIds.map(id => sql`${id}`), sql`, `)}) LIMIT 1`);
  return !!row;
}

const dueSql = sql`(i.state <> 'live'
  OR (c.state = 'holding' AND (c.initiated_at + ${CONSULT_HOLD_CONFIRM_SECONDS} * interval '1 second' <= clock_timestamp()
    OR c.hold_operation_id IS NULL
    OR EXISTS (SELECT 1 FROM operations ho WHERE ho.id = c.hold_operation_id AND ho.state IN ('effected', 'failed', 'cancelled'))))
  OR (c.state = 'offered' AND ((c.alerted_at IS NULL AND c.initiated_at + ${CONSULT_SETUP_SECONDS} * interval '1 second' <= clock_timestamp())
    OR c.alerted_at + ${CONSULT_ALERTING_SECONDS} * interval '1 second' <= clock_timestamp()
    OR (c.target_kind = 'agent' AND NOT EXISTS (SELECT 1 FROM agent_sessions s WHERE s.user_id = c.target_user_id AND s.state = 'active'))
    -- Stage 5f: an outside number's dial the fence or the provider refused never rings.
    OR EXISTS (SELECT 1 FROM commands oc WHERE oc.id = c.originate_command_id AND oc.state = 'failed')))
  OR (c.state = 'accepted' AND c.accepted_at + ${CONSULT_CONNECT_SECONDS} * interval '1 second' <= clock_timestamp())
  -- Review C1 (R3): never while the owner's line is down — she is not there to be put back with the caller.
  OR (c.state IN ('offered', 'accepted', 'connected') AND c.owner_lost_at IS NULL AND c.initiated_at + c.max_seconds * interval '1 second' <= clock_timestamp())
  OR (c.state IN ('connected', 'conferenced') AND c.owner_lost_at + ${OWNER_REATTACH_SECONDS} * interval '1 second' <= clock_timestamp()))`;

/** The engine tick: every open consult whose timer ran out, whose bound was reached, or whose owner did not come back. */
export async function sweepConsults(owner: EngineLease): Promise<void> {
  const due = await db.execute<{ id: string }>(sql`SELECT c.id FROM consults c JOIN interactions i ON i.id = c.interaction_id
    WHERE c.state IN ('holding', 'offered', 'accepted', 'connected', 'conferenced') AND ${dueSql} ORDER BY c.initiated_at LIMIT 50`);
  for (const row of due) await tickItem(owner, "consult", row.id, () => decide(owner, d => resolveDue(d, row.id)));
  // 5f review M2's backstop: the outside leg's end never seen — the caller is not left held for it.
  const waiting = await db.execute<{ id: string }>(sql`SELECT c.id FROM consults c JOIN interactions i ON i.id = c.interaction_id
    WHERE c.target_kind = 'external' AND c.state = 'cancelled' AND i.state = 'live'
      AND c.resolved_at + ${OUTSIDE_END_WAIT_SECONDS} * interval '1 second' <= clock_timestamp() AND ${unholdWaitingSql(sql`c.id`, sql`c.interaction_id`)} LIMIT 50`);
  for (const row of waiting) await tickItem(owner, "consult-unhold", row.id, () => decide(owner, async d => {
    const [c] = await d.tx.select().from(consults).where(eq(consults.id, row.id)).for("update");
    if (c) await unholdAfterOutside(d, c, "leg-end-not-seen");
  }));
}
async function resolveDue(d: Decision, consultId: string): Promise<void> {
  const [c] = await d.tx.select().from(consults).where(eq(consults.id, consultId)).for("update");
  if (!c || !(OPEN as readonly string[]).includes(c.state)) return;
  const [i] = await d.tx.select({ state: interactions.state }).from(interactions).where(eq(interactions.id, c.interactionId)).for("update");
  // Re-read under the lock: an accept, a join or a re-attach may have landed since the scan.
  const [still] = await d.tx.execute<{ due: boolean; owner_lost: boolean; bound: boolean }>(sql`SELECT ${dueSql} AS due,
    COALESCE(c.owner_lost_at + ${OWNER_REATTACH_SECONDS} * interval '1 second' <= clock_timestamp(), false) AS owner_lost,
    c.initiated_at + c.max_seconds * interval '1 second' <= clock_timestamp() AS bound
    FROM consults c JOIN interactions i ON i.id = c.interaction_id WHERE c.id = ${consultId}`);
  if (!still?.due) return;
  if (i?.state !== "live") return cancelConsultsAtEnd(d, scopeOf(c));
  if (c.state === "holding") return settleHoldingConsult(d, c.interactionId);
  if (still.owner_lost && (c.state === "connected" || c.state === "conferenced")) {
    // The owner's window ran out: the call is the colleague's, if she is with the caller (else C1's fallback). A caller
    // still on the consult's hold stays held; she resumes.
    await d.event("consult.agent_released", { legId: c.fromLegId, why: "originator-lost", wrapUp: false, terminateCommandId: null }, scopeOf(c));
    if (!(await agentWithCaller(d, c.interactionId))) { await fallBackIfEmpty(d, scopeOf(c), null); return; }
    await passOwnership(d, c, c.targetUserId!, "originator-lost");
    return close(d, c, "completed", "originator-lost", { targetTookAt: await clock(d) });
  }
  if (c.ownerLostAt) return;
  if (c.state === "connected") return still.bound ? backToCaller(d, c, "max-seconds") : undefined;
  if (c.state === "offered") {
    const [dial] = c.originateCommandId ? await d.tx.select({ state: commands.state, failureReason: commands.failureReason }).from(commands)
      .where(eq(commands.id, c.originateCommandId)) : [];
    if (dial?.state === "failed") return failConsult(d, c, "setup", { originateRefused: dial.failureReason });
    return failConsult(d, c, c.alertedAt ? "no-answer" : "setup");
  }
  if (c.state === "accepted") return failConsult(d, c, "connect");
}

// ---------------------------------------------------------------- the console's read

export type ConsultView = {
  id: string; interactionId: string; role: "originator" | "target";
  state: "holding" | "offered" | "accepted" | "connected" | "conferenced" | "completed" | "cancelled" | "failed";
  withName: string; note: string | null; initiatedAt: string; connectedAt: string | null; conferencedAt: string | null; resolvedAt: string | null;
  failureCause: FailureCause | null; closeReason: CloseReason | null;
  owner: "me" | "other"; ownerLostUntil: string | null; endsAt: string | null; leftBy: "me" | "other" | null;
  /** Ruling I2: the caller became this user's (always true for the originator). The colleague owes a wrap-up only then. */
  tookCall: boolean;
  /** Stage 5f: a colleague, or an outside number (`withName` is then the destination's label). */
  targetKind: "agent" | "external";
  /** Stage 5f: an outside number's endpoint is ringing (TX-4's alerting point) — "Ringing", not just "Calling". */
  alerting: boolean;
  /** An outside number's dial the phone provider refused for its country (`provider_country_blocked:<ISO>`), or null. */
  refused: string | null;
};
/**
 * The console's view of the consult this user is in (the busy console's 1 s status read): the latest one on a live
 * call, or resolved in the last minute so the console can say how it ended. Read-only; it authorises nothing.
 */
export async function readConsultView(userId: string): Promise<ConsultView | null> {
  const [row] = await db.execute<{ id: string; interaction_id: string; from_user_id: string; state: ConsultView["state"]; from_name: string; target_name: string | null;
    note: string | null; initiated_at: Date; connected_at: Date | null; conferenced_at: Date | null; resolved_at: Date | null; failure_cause: ConsultView["failureCause"];
    close_reason: CloseReason | null; owner_user_id: string | null; owner_lost_at: Date | null; max_seconds: number; left_by_user_id: string | null;
    target_took_at: Date | null; target_kind: "agent" | "external"; alerted_at: Date | null; refused: string | null }>(sql`
    SELECT c.*, COALESCE(NULLIF(fu.name, ''), fu.email) AS from_name, COALESCE(NULLIF(tu.name, ''), tu.email, xd.label) AS target_name, i.owner_user_id,
      (SELECT oc.failure_reason FROM commands oc WHERE oc.id = c.originate_command_id AND oc.failure_reason LIKE 'provider_country_blocked%') AS refused
    FROM consults c JOIN interactions i ON i.id = c.interaction_id JOIN users fu ON fu.id = c.from_user_id LEFT JOIN users tu ON tu.id = c.target_user_id
      LEFT JOIN transfer_destinations xd ON xd.id = c.destination_id
    WHERE (c.from_user_id = ${userId} OR c.target_user_id = ${userId})
      AND ((c.state IN ('holding', 'offered', 'accepted', 'connected', 'conferenced') AND i.state = 'live')
        OR c.resolved_at > clock_timestamp() - ${CONSULT_VIEW_SECONDS} * interval '1 second')
      -- The colleague is not part of an ask still waiting for the hold, nor one that never got it (review C2).
      AND NOT (c.from_user_id <> ${userId} AND (c.state = 'holding' OR COALESCE(c.failure_cause = 'hold-failed', false)))
    ORDER BY c.initiated_at DESC LIMIT 1`);
  if (!row) return null;
  const iso = (v: Date | null) => v ? new Date(v).toISOString() : null;
  const role = row.from_user_id === userId ? "originator" : "target";
  const open = (OPEN as readonly string[]).includes(row.state);
  // Stage 5f: a call handed to an outside party has no owner — nobody here has it any more.
  const owner = row.owner_user_id ?? (row.target_kind === "external" && row.target_took_at ? null : row.from_user_id);
  return { id: row.id, interactionId: row.interaction_id, role, state: row.state, withName: (role === "originator" ? row.target_name : row.from_name) ?? "",
    note: row.note, initiatedAt: iso(row.initiated_at)!, connectedAt: iso(row.connected_at), conferencedAt: iso(row.conferenced_at), resolvedAt: iso(row.resolved_at),
    failureCause: row.failure_cause, closeReason: row.close_reason, owner: owner === userId ? "me" : "other",
    ownerLostUntil: open && row.owner_lost_at ? new Date(new Date(row.owner_lost_at).getTime() + OWNER_REATTACH_SECONDS * 1000).toISOString() : null,
    endsAt: ["holding", "offered", "accepted", "connected"].includes(row.state) ? new Date(new Date(row.initiated_at).getTime() + row.max_seconds * 1000).toISOString() : null,
    leftBy: row.left_by_user_id ? (row.left_by_user_id === userId ? "me" : "other") : null,
    tookCall: role === "originator" || row.target_took_at !== null, targetKind: row.target_kind, alerting: row.alerted_at !== null, refused: row.refused };
}
