import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { admissions, interactions, joinTokens, legs, mediaSessions, resources } from "@/lib/db/schema/engine";
import { commands, operations } from "@/lib/db/schema/executor";
import { adapterBindings, observationInbox, rawPayloads } from "@/lib/db/schema/observations";
import { users } from "@/lib/db/schema/auth";
import { agentSessions, tenants } from "@/lib/db/schema/scope";
import { disposeInstructionReceipt } from "@/lib/inbox/persist";
import { newId } from "@/lib/ids";
import { mintJoinToken } from "@/lib/tokens/join";
import { DEFAULT_MAX_LEG_SECONDS } from "@/lib/driver/conference";
import { decide, type Decision } from "./decide";
import type { EngineLease } from "./lease";
import { buildAgentPlan, type AgentDocumentPlan } from "./plan/agent";
import type { SupervisorDocumentPlan } from "./plan/supervisor";
import { endSupervisionsOfLead, planSupervisorJoin, type SupervisorJoinRefusal } from "./supervise";
import { agentJoinedSql, agentStillDeparting, queueTermination, supersedeAgentLegs, terminateWithdrawnAgentLegs } from "./reattach";
import { JOIN_ALLOWANCE_MS, RESPONSE_ALLOWANCE_MS } from "./plan/inbound";
import { noteAccept, visitAdmitsAgent } from "./voicemail";
import { queueVisits } from "@/lib/db/schema/never-stranded";
import { transferAdmitsAccept, transferAdmitsJoin, transferredAway } from "./transfer";
import { assignmentAdmitsAccept } from "./assign";
import { holdCappedAway } from "./hold";
import { cancelConsultsAtEnd, consultEntry, consultOnlyLegSql, consultReleasedAway, consultStillJoining, declineConsult, leaveInDecision, noteConsultAccepted, roomTakenBesidesAgents } from "./consult";
import { externalPresentSql } from "./external-transfer";
import { ownWorkSql } from "./agent-status";
import { hangUpBeforeAnswer, ringingOutbound } from "./outbound";
import { outboundAttempts } from "@/lib/db/schema/outbound";
import { callOutcomeSet } from "@/lib/campaigns/outcome-sets";
import { findOutcome } from "@/lib/campaigns/builtin";
import { planLeadAfterAttempt } from "@/lib/campaigns/verdict";
import { leadNumbers } from "@/lib/db/schema/lists";
import { recordObjection } from "@/lib/outbound/suppression";
import { doneByWrapUp } from "./worklist";
import { checkBooking, insertBooking, settleCallbackByWrapUp } from "./callbacks";
import type { CallbackBooking, CallbackBookingRefusal } from "@/lib/outbound/callbacks";
import { callAnalyses } from "@/lib/db/schema/ai";
import type { WrapUpAi } from "@/lib/ai/draft-types";
import type { Tx } from "@/lib/db/client";
import { renderer } from "@/lib/driver";
import { driverConfig } from "@/lib/driver/config";

/**
 * The agent leg (`05` v3 OR-2, SP-1–SP-3; `06` r2 ADM-2).
 *
 * Two decisions, both by the leased engine:
 *
 *  1. **Accept** — an agent session at its current generation takes a live
 *     call. This mints a single-use join token and nothing else: no leg, no
 *     admission, no command. The call has not been joined, and writing an
 *     admission for a browser that may never connect would be a member that
 *     exists only in our tables.
 *  2. **Join** — Twilio asks our TwiML App's voice URL what to do with the
 *     browser's call. The token is spent, every authority it names is
 *     re-checked against *current* state, and only then are the agent leg, its
 *     `admitted` row and its `member.join` command committed — before the
 *     document is handed over (ADM-2), exactly as the inbound path does.
 *
 * M0 limits, stated rather than implied: one agent per call; accepting does
 * not bump `routingGeneration` (no offer groups exist yet to make ownership
 * change); the tenant is the instance's single tenant (users carry none).
 */

/**
 * The one authoritative agent session per agent (`05` v3 SP-3).
 *
 * A new claim of authority — a login, a second tab or device, a reload — ends
 * the previous session and starts one at the next generation, and (`B6` A1)
 * removes the previous generation's live legs in the same decision rather
 * than trusting the old console to notice. The partial unique index makes
 * "one active session" a database fact.
 *
 * Users carry no tenant (the schema is frozen), so M0 takes the instance's
 * single tenant and refuses to guess when there is more than one.
 */
export async function claimSession(owner: EngineLease, userId: string, userAgent: string | null, resume = false): Promise<{ agentSessionId: string; generation: number }> {
  return decide(owner, async d => {
    const { tx } = d;
    const all = await tx.select({ id: tenants.id }).from(tenants).limit(2);
    if (all.length !== 1) throw new Error("tenant_ambiguous");
    const previous = await tx.select().from(agentSessions).where(eq(agentSessions.userId, userId)).for("update");
    const superseded = previous.filter(p => p.state === "active");
    for (const old of superseded) {
      await tx.update(agentSessions).set({ state: "ended", endedAt: sql`clock_timestamp()` }).where(eq(agentSessions.id, old.id));
      await supersedeAgentLegs(d, old.id);
    }
    // MS-5 (0037): a fresh Go available starts the miss counter again; a console resuming by itself (a reload, a
    // reconnect) is the same agent at the same desk, and keeps the counter and Away (missed calls) it had.
    const kept = resume ? superseded.find(p => p.awaySince) ?? superseded.find(p => p.consecutiveMisses > 0) : undefined;
    const carried = kept ? { consecutiveMisses: kept.consecutiveMisses, awayReason: kept.awayReason, awaySince: kept.awaySince } : {};
    // 5e review I2: a lead who takes calls in the console cannot also monitor one — going Available ends her monitoring
    // in this decision (`lead_busy`: muted first, her leg ended), before the session that could take a call exists.
    await endSupervisionsOfLead(d, userId, "went available in the console", "lead_busy");
    const id = newId("ses"), generation = previous.reduce((max, p) => Math.max(max, p.generation), 0) + 1;
    await tx.insert(agentSessions).values({ id, tenantId: all[0].id, userId, generation, userAgent: userAgent?.slice(0, 256) ?? null,
      lastHeartbeatAt: sql`clock_timestamp()`, ...carried });
    await d.event("agent.session_claimed", { agentSessionId: id, superseded: superseded.map(p => p.id),
      ...(kept ? { carried: { misses: kept.consecutiveMisses, away: !!kept.awaySince } } : {}) },
      { tenantId: all[0].id, agentSessionGeneration: generation });
    return { agentSessionId: id, generation };
  });
}

export type AcceptResult =
  | { status: "accepted"; joinToken: string; joinTokenId: string; expiresAt: string; interactionId: string }
  | { status: "refused"; reason: "stale_session" | "offer_gone" };

export async function acceptOffer(owner: EngineLease, args: { userId: string; agentSessionId: string; generation: number; interactionId: string }): Promise<AcceptResult> {
  return decide(owner, async d => {
    const { tx } = d;
    const [session] = await tx.select().from(agentSessions).where(eq(agentSessions.id, args.agentSessionId)).for("update");
    if (!session || session.userId !== args.userId || session.state !== "active" || session.generation !== args.generation)
      return { status: "refused", reason: "stale_session" } as const;
    const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, args.interactionId)).for("update");
    const session0 = interaction && await openCustomerSession(d, interaction.id);
    // Stage 5c: a consult admits a second agent by design — the colleague asked, or the originator re-attaching.
    const consult = interaction && session0 ? await consultEntry(d, interaction.id, session.userId, session.id, "accept") : null;
    if (!interaction || interaction.state !== "live" || interaction.tenantId !== session.tenantId || !session0 || consult === "deny" ||
        (consult ? await roomTakenBesidesAgents(d, session0.id) : await hasCurrentAgent(d, session0.id, interaction.routingGeneration)) ||
        // MW-1/MW-6: an accept at or after max wait is late; one before it opens the grace.
        !(await visitAdmitsAgent(tx, interaction.id)) ||
        // TX-3/TX-6: a call in transfer is offered only to its target, a return
        // only to its originator; a return reservation takes no other work.
        !(await transferAdmitsAccept(d, interaction.id, session.userId, session.id)) ||
        // A queued forced offline, or Away (missed calls, 0037): no new work, only what is already theirs.
        ((session.pendingOfflineAt || session.awaySince) && !(await ownWork(d, interaction.id, session.userId))) ||
        // 0037: a call a lead assigned is its target's alone; their accept closes the assignment.
        !(await assignmentAdmitsAccept(d, interaction.id, session.userId))) return { status: "refused", reason: "offer_gone" } as const;
    if (consult === "target") await noteConsultAccepted(d, interaction.id, session.userId, session.id);
    await noteAccept(tx, interaction.id);
    const minted = await mintJoinToken({ interactionId: interaction.id, mediaSessionId: session0.id, tenantId: interaction.tenantId,
      agentSessionId: session.id, agentSessionGeneration: session.generation, routingGeneration: interaction.routingGeneration }, tx);
    await d.event("offer.accepted", { agentSessionId: session.id, joinTokenId: minted.id },
      { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id,
        routingGeneration: interaction.routingGeneration, agentSessionGeneration: session.generation });
    return { status: "accepted", joinToken: minted.token, joinTokenId: minted.id, expiresAt: minted.expiresAt.toISOString(), interactionId: interaction.id } as const;
  });
}

/**
 * EC console watchdog: the console gave up on an accept whose browser never reached the call — its phone line
 * was dead (a punt, a lost socket) or the join never connected within its 20 s "Connecting" limit. Without this
 * the caller stayed behind the accept: MW-6's grace and review EA A1's unconfirmed-join hold kept max wait waiting
 * until the token expired, and the agent showed as ringing. So, for THIS session's accept on this call:
 *
 *  - an unspent join token is spent, so the browser's INVITE turning up late joins nobody (`token_spent`);
 *  - a join already decided whose member never reached the room is withdrawn and its leg ended, as max wait
 *    withdraws one (MW-1, review EB A1) — the room is free again;
 *  - with no other accept still connecting, MW-6's grace is given back (`accepted_at`): it was earned by an accept
 *    that could still connect, and this one cannot.
 *
 * The caller never left the queue: they are offered again at once, to everyone. A member who did join is left
 * alone (`joined: true`): the console's own hang-up of that leg is a lost agent, handled as one (SP-4).
 */
export type ReleaseResult = { status: "released"; joined: boolean } | { status: "refused"; reason: "stale_session" };
export async function releaseAccept(owner: EngineLease, args: { userId: string; agentSessionId: string; generation: number; interactionId: string;
  reason: "no-leg" | "line-down" }): Promise<ReleaseResult> {
  return decide(owner, async d => {
    const { tx } = d;
    const [session] = await tx.select().from(agentSessions).where(eq(agentSessions.id, args.agentSessionId)).for("update");
    if (!session || session.userId !== args.userId || session.state !== "active" || session.generation !== args.generation)
      return { status: "refused", reason: "stale_session" } as const;
    const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, args.interactionId)).for("update");
    if (!interaction || interaction.tenantId !== session.tenantId) return { status: "released", joined: false } as const;
    const spent = await tx.update(joinTokens).set({ usedAt: sql`clock_timestamp()` })
      .where(and(eq(joinTokens.agentSessionId, session.id), eq(joinTokens.interactionId, interaction.id), isNull(joinTokens.usedAt)))
      .returning({ id: joinTokens.id });
    const mine = await tx.select({ id: admissions.id, legId: admissions.legId,
      joined: sql<boolean>`${agentJoinedSql(legs.id, admissions.operationId)}` })
      .from(admissions).innerJoin(legs, eq(legs.id, admissions.legId))
      .where(and(eq(admissions.interactionId, interaction.id), eq(admissions.role, "agent"), eq(admissions.state, "admitted"), eq(legs.agentSessionId, session.id)))
      .for("update", { of: admissions });
    const unjoined = mine.filter(m => !m.joined).map(m => m.id);
    const scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
    if (unjoined.length) {
      await tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` }).where(inArray(admissions.id, unjoined));
      await terminateWithdrawnAgentLegs(d, scope, unjoined);
    }
    // Stage 5c: a colleague's accept of a consult that never connected fails the consult at once (not at its 10 s).
    if (unjoined.length || spent.length) await declineConsult(d, interaction.id, session.userId, "connect");
    if (!spent.length && !unjoined.length) return { status: "released", joined: mine.length > 0 } as const;
    await tx.execute(sql`UPDATE queue_visits SET accepted_at = NULL WHERE interaction_id = ${interaction.id} AND state = 'waiting' AND accepted_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM join_tokens t WHERE t.interaction_id = ${interaction.id} AND t.used_at IS NULL AND t.expires_at > clock_timestamp())
      AND NOT EXISTS (SELECT 1 FROM admissions a WHERE a.interaction_id = ${interaction.id} AND a.role = 'agent' AND a.state = 'admitted')`);
    await d.event("offer.released", { agentSessionId: session.id, reason: args.reason, joinTokenIds: spent.map(t => t.id), withdrawnAdmissions: unjoined },
      { ...scope, routingGeneration: interaction.routingGeneration, agentSessionGeneration: session.generation });
    return { status: "released", joined: mine.length > unjoined.length } as const;
  });
}

/**
 * EC console watchdog: the console's phone line dropped (or came back). Offers are pulled, so a console whose line
 * is down already takes none; this tells the engine at once rather than when its heartbeat ages out 30 s later.
 * The heartbeat is MW-2's "demonstrably present" and the transfer picker's "available", and a console that cannot
 * take a call is neither: down clears it, up stamps it. Recorded with the console's reason, so a lead reading the
 * log sees why the agent dropped out.
 */
export type LineResult = { status: "noted" } | { status: "refused"; reason: "stale_session" };
export async function noteLine(owner: EngineLease, args: { userId: string; agentSessionId: string; generation: number; up: boolean; reason: string | null }): Promise<LineResult> {
  return decide(owner, async d => {
    const { tx } = d;
    const [session] = await tx.select().from(agentSessions).where(eq(agentSessions.id, args.agentSessionId)).for("update");
    if (!session || session.userId !== args.userId || session.state !== "active" || session.generation !== args.generation)
      return { status: "refused", reason: "stale_session" } as const;
    await tx.update(agentSessions).set({ lastHeartbeatAt: args.up ? sql`clock_timestamp()` : null }).where(eq(agentSessions.id, session.id));
    await d.event(args.up ? "agent.line_restored" : "agent.line_lost", { agentSessionId: session.id, reason: args.reason },
      { tenantId: session.tenantId, agentSessionGeneration: session.generation });
    return { status: "noted" } as const;
  });
}

async function ownWork(d: Decision, interactionId: string, userId: string): Promise<boolean> {
  const [row] = await d.tx.execute<{ ok: boolean }>(sql`SELECT ${ownWorkSql(interactionId, userId)} AS ok`);
  return row.ok === true;
}
async function openCustomerSession(d: Decision, interactionId: string) {
  const [session] = await d.tx.select().from(mediaSessions).where(and(eq(mediaSessions.interactionId, interactionId),
    eq(mediaSessions.kind, "main-customer"), eq(mediaSessions.state, "open"))).for("update");
  return session;
}
/** Plan 03 P1: the agent's own room of an outbound call, before the answer promotes it to `main-customer`. */
async function openOutboundRoom(d: Decision, interactionId: string) {
  const [session] = await d.tx.select().from(mediaSessions).where(and(eq(mediaSessions.interactionId, interactionId),
    eq(mediaSessions.kind, "outbound-prejoin"), eq(mediaSessions.state, "open"))).for("update");
  return session;
}
async function hasCurrentAgent(d: Decision, mediaSessionId: string, routingGeneration: number): Promise<boolean> {
  const rows = await d.tx.select({ id: admissions.id }).from(admissions).where(and(eq(admissions.mediaSessionId, mediaSessionId),
    eq(admissions.role, "agent"), eq(admissions.state, "admitted"), eq(admissions.routingGeneration, routingGeneration))).limit(1);
  if (rows.length > 0 || await agentStillDeparting(d, mediaSessionId)) return true;
  // 0018: an external party the caller was handed to holds the room like a current agent.
  const [external] = await d.tx.execute<{ present: boolean }>(sql`SELECT ${externalPresentSql(mediaSessionId)} AS present`);
  return external.present === true;
}

export interface AgentJoinContext {
  inboxId: bigint; accountSid: string; callSid: string;
  /** The Device identity Twilio asserts (`From: client:<identity>`); we mint it as the agent session id.
   * Null where the provider asserts none (Telnyx): the join token alone is the credential. */
  identity: string | null;
  /** A hash the receipt kept only because it matched a minted `join_tokens` row. */
  tokenHash: string;
  baseUrl: string; region?: string | null; maxLegSeconds?: number;
}
/** DI A2: an agent session is authority only while its owner's account is switched on. */
export async function ownerActive(d: Decision, userId: string): Promise<boolean> {
  const [user] = await d.tx.select({ deactivatedAt: users.deactivatedAt }).from(users).where(eq(users.id, userId)).for("share");
  return !!user && user.deactivatedAt === null;
}
export type AgentJoinRefusal = "unknown_token" | "token_spent" | "token_expired" | "identity_mismatch" | "stale_session"
  | "interaction_gone" | "stale_generation" | "agent_already_joined" | "join_replay_unproven" | "transfer_not_accepted" | "account_deactivated"
  | SupervisorJoinRefusal;
/** Stage 5e: `document` says which renderer answers the leg — an agent's join, or a lead's muted supervisor join. */
export type AgentJoinResult =
  | { status: "planned"; commandId: string; plan: AgentDocumentPlan; document: "agent" }
  | { status: "planned"; commandId: string; plan: SupervisorDocumentPlan; document: "supervisor" }
  | { status: "refused"; reason: AgentJoinRefusal };

export async function planAgentJoin(owner: EngineLease, ctx: AgentJoinContext): Promise<AgentJoinResult> {
  return decide(owner, async d => {
    const { tx } = d;
    const [receipt] = await tx.select().from(observationInbox).where(eq(observationInbox.id, ctx.inboxId)).for("update");
    if (!receipt || receipt.signatureVerified !== "yes" || receipt.eventType !== "instruction-request:agent-join") throw new Error("verified_instruction_receipt_required");
    if (receipt.state !== "pending") throw new Error("instruction_receipt_already_disposed");
    const [token] = await tx.select().from(joinTokens).where(eq(joinTokens.tokenHash, ctx.tokenHash)).for("update");
    const refuse = async (reason: AgentJoinRefusal) => {
      // Single use means single PRESENTATION: a refused join still spends it.
      if (token && !token.usedAt) await tx.update(joinTokens).set({ usedAt: sql`clock_timestamp()` }).where(eq(joinTokens.id, token.id));
      await tx.update(observationInbox).set({ state: "refused", appliedAt: null }).where(eq(observationInbox.id, ctx.inboxId));
      await tx.update(rawPayloads).set({ body: sql`${rawPayloads.body} || ${JSON.stringify({ disposition: { state: "refused", reason } })}::jsonb` })
        .where(eq(rawPayloads.id, receipt.rawPayloadRef));
      const [owner] = token ? await tx.select({ clientId: interactions.clientId }).from(interactions).where(eq(interactions.id, token.interactionId)) : [];
      await d.event("agent.join_refused", { reason, joinTokenId: token?.id ?? null },
        token && owner ? { tenantId: token.tenantId, clientId: owner.clientId, interactionId: token.interactionId } : {});
      return { status: "refused", reason } as const;
    };
    // OBS-24: a second instruction request for the same call is refused, never
    // answered again, until XP-13 says which retries are the same request.
    const [bound] = await tx.select({ id: adapterBindings.id }).from(adapterBindings).where(and(eq(adapterBindings.driver, driverConfig().id),
      eq(adapterBindings.providerScope, ctx.accountSid), eq(adapterBindings.providerId, ctx.callSid), eq(adapterBindings.ourKind, "leg")));
    if (bound) return refuse("join_replay_unproven");
    if (!token) return refuse("unknown_token");
    if (token.usedAt) return refuse("token_spent");
    const [live] = await tx.execute(sql`SELECT 1 AS ok FROM join_tokens WHERE id = ${token.id} AND expires_at > clock_timestamp()`);
    if (!live) return refuse("token_expired");
    // Stage 5e: a lead's monitor token — her supervisor leg, decided on its own authorities (`lib/engine/supervise.ts`).
    if (token.monitorSessionId) return planSupervisorJoin(d, ctx, token, refuse);
    if (!token.agentSessionId) return refuse("unknown_token");
    // The token is bound to the Device it was minted for, not merely to a
    // signed-in user: a token lifted from one console cannot be spent by another.
    // Only where the provider asserts a Device (Twilio); Telnyx's null means the token is the sole credential.
    if (ctx.identity !== null && ctx.identity !== token.agentSessionId) return refuse("identity_mismatch");
    const [session] = await tx.select().from(agentSessions).where(eq(agentSessions.id, token.agentSessionId)).for("update");
    if (!session || session.state !== "active" || session.generation !== token.agentSessionGeneration || session.tenantId !== token.tenantId)
      return refuse("stale_session");
    // DI A2: the account was switched off and its session's teardown is still pending.
    if (!(await ownerActive(d, session.userId))) return refuse("account_deactivated");
    const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, token.interactionId)).for("update");
    // Plan 03 P1: an outbound call's token names the agent's own room (`outbound-prejoin`); every other the caller's.
    const media = interaction && (await openCustomerSession(d, interaction.id) ?? await openOutboundRoom(d, interaction.id));
    if (!interaction || interaction.state !== "live" || !media || media.id !== token.mediaSessionId) return refuse("interaction_gone");
    // An outbound call is joined only by the session that dialled it, while it is still waiting for her (`sweepOutbound`'s limit).
    if (media.kind === "outbound-prejoin") {
      const [attempt] = await tx.select().from(outboundAttempts).where(eq(outboundAttempts.interactionId, interaction.id)).for("update");
      if (!attempt || attempt.agentSessionId !== session.id || attempt.placement !== "pending" || attempt.endedAt) return refuse("interaction_gone");
    }
    if (interaction.routingGeneration !== token.routingGeneration) return refuse("stale_generation");
    // MW-1: a caller who timed out is on the way to voicemail; the group is cancelled.
    const visits = await tx.select({ exitReason: queueVisits.exitReason }).from(queueVisits).where(eq(queueVisits.interactionId, interaction.id)).for("update");
    if (visits.some(v => v.exitReason === "timed-out")) return refuse("interaction_gone");
    // Stage 5c: the colleague who accepted a consult, or the originator re-attaching to one, joins beside the other agent.
    const consult = await consultEntry(d, interaction.id, session.userId, session.id, "join");
    if (consult === "deny" || (consult ? await roomTakenBesidesAgents(d, media.id) : await hasCurrentAgent(d, media.id, interaction.routingGeneration)))
      return refuse("agent_already_joined");
    if (!(await transferAdmitsJoin(d, interaction.id, session.userId))) return refuse("transfer_not_accepted");

    await tx.update(joinTokens).set({ usedAt: sql`clock_timestamp()` }).where(eq(joinTokens.id, token.id));
    const legId = newId("leg"), admissionId = newId("adm"), operationId = newId("opr"), commandId = newId("cmd");
    const routingGeneration = interaction.routingGeneration, agentSessionGeneration = session.generation;
    const scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
    await tx.insert(legs).values({ id: legId, interactionId: interaction.id, tenantId: interaction.tenantId, role: "agent",
      state: "ringing", agentSessionId: session.id, agentSessionGeneration });
    await tx.insert(adapterBindings).values({ id: newId("bnd"), driver: driverConfig().id, ourId: legId, ourKind: "leg",
      providerId: ctx.callSid, providerScope: ctx.accountSid });
    await tx.insert(resources).values({ id: legId, kind: "leg", conflictClass: "ordinary" });
    const [room] = await tx.select().from(resources).where(eq(resources.id, media.id));
    const expectations = await d.revise([{ resourceId: media.id, kind: "media_session", observedRevision: room.currentRevision, barrierSeq: room.barrierSeq },
      { resourceId: legId, kind: "leg", observedRevision: 0, barrierSeq: 0 }]);
    await tx.insert(operations).values({ id: operationId, ...scope, kind: "admit-agent-leg", effectObservation: "member.joined",
      state: "planned", effectDeadline: new Date(0) });
    await tx.insert(admissions).values({ id: admissionId, mediaSessionId: media.id, interactionId: interaction.id, legId, operationId,
      routingGeneration, agentSessionGeneration, role: "agent", state: "admitted", muteUntilAdmitted: "no", decidedAt: sql`clock_timestamp()` });
    const plan = buildAgentPlan({ interactionId: interaction.id, mediaSessionId: media.id, legId, admissionId, operationId, commandId,
      routingGeneration, agentSessionGeneration, baseUrl: ctx.baseUrl, region: ctx.region, maxLegSeconds: ctx.maxLegSeconds ?? DEFAULT_MAX_LEG_SECONDS,
      purpose: media.kind === "outbound-prejoin" ? "outbound-prejoin" : "main-customer" });
    renderer().agent(plan); // OB-8: an unrenderable plan fails inside the decision, before commit
    // The same pre-commit anchor and allowances as the inbound path.
    const [clock] = await tx.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
    const deadline = new Date(new Date(clock.at).getTime() + RESPONSE_ALLOWANCE_MS);
    await tx.update(operations).set({ effectDeadline: new Date(deadline.getTime() + JOIN_ALLOWANCE_MS) }).where(eq(operations.id, operationId));
    await tx.insert(commands).values({ id: commandId, operationId, ...scope, resourceId: media.id,
      affectedResources: expectations.map(r => r.resourceId), resourceExpectations: expectations,
      fenceClass: "strict-revision", leaderEpoch: d.leaderEpoch, decisionSeq: d.seq, decisionOrdinal: d.ordinal(),
      routingGeneration, agentSessionGeneration, campaignEpoch: null, claimId: null, reservationRefs: [],
      attemptId: null, deadlineTokenId: null, policyRef: null, dependsOn: [], deadline,
      desiredEffect: { kind: "member.join", legId, mediaSessionId: media.id, admissionId, joinTokenId: token.id, planRevision: 1 },
      effectClass: "generative-guarded", conflictClass: "ordinary", priority: "normal", capabilityRefs: [], state: "pending" });
    await d.event("agent.join_committed", { commandId, operationId, legId, joinTokenId: token.id, agentSessionId: session.id,
      deadlineAnchor: new Date(clock.at).toISOString(), deadlineAnchorKind: "pre-commit-db-sample" },
      { ...scope, routingGeneration, agentSessionGeneration });
    await disposeInstructionReceipt(tx, ctx.inboxId, { state: "applied", reason: "agent_join_initialized", interactionId: interaction.id, legId, operationId });
    return { status: "planned", commandId, plan, document: "agent" } as const;
  });
}

/**
 * `B6` B1: the join decision commits an `admitted` agent before the executor's
 * pre-send fence runs. When that fence refuses (the session was superseded in
 * between), no document was handed over — but the admission would otherwise
 * stand, and hide a waiting caller from every offer until they hang up.
 * Only a command with NO submission is unwound; anything submitted keeps its
 * execution uncertainty.
 */
export async function abandonUnsentJoin(owner: EngineLease, commandId: string, reason: string): Promise<void> {
  await decide(owner, async d => {
    const { tx } = d;
    const [command] = await tx.select().from(commands).where(eq(commands.id, commandId)).for("update");
    if (!command || command.state !== "pending" || command.desiredEffect.kind !== "member.join") return;
    const sent = await tx.execute(sql`SELECT 1 FROM command_submissions WHERE command_id = ${commandId} LIMIT 1`);
    if (sent.length) return;
    await tx.update(commands).set({ state: "failed", failureReason: "dispatch_refused", settledAt: sql`clock_timestamp()` }).where(eq(commands.id, commandId));
    await tx.update(operations).set({ state: "failed", failureReason: "dispatch_refused", settledAt: sql`clock_timestamp()` })
      .where(and(eq(operations.id, command.operationId), eq(operations.state, "planned")));
    await tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` }).where(eq(admissions.id, String(command.desiredEffect.admissionId)));
    await d.event("agent.join_abandoned", { commandId, legId: command.desiredEffect.legId, reason },
      { tenantId: command.tenantId, clientId: command.clientId, interactionId: command.interactionId });
  });
}

/**
 * The agent hangs up (B8's finding): the call is over, for the customer too.
 *
 * Without this, a deliberate hang-up is indistinguishable from a dropped leg —
 * the engine would hold the customer and offer the call straight back to the
 * same console, which re-attaches automatically. Recorded BEFORE the browser
 * disconnects, so the agent's `member.left` finds its admission already
 * withdrawn and takes no re-attach path. The customer's leg is ended by the
 * executor; CL-1's end-on-exit then closes the room, and the call closes on
 * the observed `session.ended`.
 */
export type HangUpResult = { status: "ended" } | { status: "refused"; reason: "stale_session" | "not_on_call" };
export async function hangUp(owner: EngineLease, args: { userId: string; agentSessionId: string; generation: number; interactionId: string }): Promise<HangUpResult> {
  return decide(owner, async d => {
    const { tx } = d;
    const [session] = await tx.select().from(agentSessions).where(eq(agentSessions.id, args.agentSessionId)).for("update");
    if (!session || session.userId !== args.userId || session.state !== "active" || session.generation !== args.generation)
      return { status: "refused", reason: "stale_session" } as const;
    const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, args.interactionId)).for("update");
    if (!interaction || interaction.state !== "live") return { status: "refused", reason: "not_on_call" } as const;
    // `C0` B: idempotent for an agent whose leg already left (the request was
    // slow, or retried after the browser disconnected): this session's leg in
    // the call is enough, provided no OTHER agent now holds it.
    const agentRows = await tx.select({ admission: admissions, leg: legs }).from(admissions).innerJoin(legs, eq(legs.id, admissions.legId))
      .where(and(eq(admissions.interactionId, interaction.id), eq(admissions.role, "agent"))).for("update");
    const minesAll = agentRows.filter(r => r.leg.agentSessionId === session.id);
    const current = minesAll.find(r => r.admission.state === "admitted");
    // A blind transfer (or the hold cap) ended this agent's talk: their Hang up (a
    // console that had not yet noticed) must not end the call the caller is being moved on.
    const mineLegs = minesAll.map(r => r.leg.id);
    if (!current && (await transferredAway(d, mineLegs) || await holdCappedAway(d, mineLegs) || await consultReleasedAway(d, mineLegs)))
      return { status: "refused", reason: "not_on_call" } as const;
    const mine = current ?? minesAll[0];
    const scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
    // Plan 03 P2 (`dial-cancel`): Hang up before her own line has joined the room she dialled from — nothing of hers
    // is in it yet, so the dial itself is called off: never placed, her join token spent, so a join arriving after
    // this joins nobody and dials nobody.
    if (!minesAll.length && interaction.direction === "outbound") {
      const [own] = await tx.select({ id: outboundAttempts.id }).from(outboundAttempts).where(and(eq(outboundAttempts.interactionId, interaction.id),
        eq(outboundAttempts.agentSessionId, session.id), isNull(outboundAttempts.endedAt)));
      if (own && await ringingOutbound(d, interaction.id)) {
        await hangUpBeforeAnswer(d, scope);
        await d.event("call.ended_by_agent", { agentSessionId: session.id, agentLegId: null, terminations: [], beforeAnswer: true, beforeJoin: true },
          { ...scope, agentSessionGeneration: session.generation });
        return { status: "ended" } as const;
      }
    }
    // Stage 5c: with another agent on the call by design (a consult, a three-way), Hang up is Leave call — never the caller's end.
    const othersAdmitted = agentRows.some(r => r.leg.agentSessionId !== session.id && r.admission.state === "admitted");
    let joiningAsk = false;
    if (current) {
      // Ruling I1: also the colleague's Hang up while the owner's line is down — never the caller's end while another
      // agent's re-attach window is open: she leaves, and the caller falls back to the owner's window and the queue.
      const left = await leaveInDecision(d, interaction.id, { userId: session.userId, legId: current.leg.id });
      if (left.status === "left") return { status: "ended" } as const;
      // The other is a colleague still joining her ask: Hang up ends the call, and withdraws the ask with it (below).
      if (othersAdmitted) joiningAsk = await consultStillJoining(d, interaction.id);
    }
    if (!mine || (othersAdmitted && !joiningAsk)) return { status: "refused", reason: "not_on_call" } as const;
    // Plan 03 P1: an outbound call still ringing — the customer leg is released (an unsent origination cancelled, a
    // sent one ended), never "terminated" as a caller in the room would be.
    if (await ringingOutbound(d, interaction.id)) {
      await tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` })
        .where(inArray(admissions.id, agentRows.filter(r => r.leg.agentSessionId === session.id).map(r => r.admission.id)));
      await hangUpBeforeAnswer(d, scope);
      await d.event("call.ended_by_agent", { agentSessionId: session.id, agentLegId: mine.admission.legId, terminations: [], beforeAnswer: true },
        { ...scope, agentSessionGeneration: session.generation });
      return { status: "ended" } as const;
    }
    const customers = await tx.select().from(admissions).where(and(eq(admissions.interactionId, interaction.id),
      eq(admissions.role, "customer"), eq(admissions.state, "admitted"))).for("update");
    await tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` })
      .where(inArray(admissions.id, [...agentRows.filter(r => r.leg.agentSessionId === session.id).map(r => r.admission.id), ...customers.map(c => c.id)]));
    // A hold queued by an earlier departure is moot once the caller is ended.
    await tx.update(commands).set({ state: "cancelled", failureReason: "call_ended_by_agent", settledAt: sql`clock_timestamp()` })
      .where(and(eq(commands.interactionId, interaction.id), eq(commands.state, "pending"), sql`${commands.desiredEffect}->>'kind' = 'member.hold'`));
    const ended = [];
    for (const c of customers) ended.push({ legId: c.legId, ...(await queueTermination(d, scope, c.legId!)) });
    // Stage 5c: an ask still ringing is withdrawn with the call — the colleague's late accept or join finds nothing.
    await cancelConsultsAtEnd(d, scope, "call-ended");
    await d.event("call.ended_by_agent", { agentSessionId: session.id, agentLegId: mine.admission.legId, terminations: ended },
      { ...scope, agentSessionGeneration: session.generation });
    return { status: "ended" } as const;
  });
}

/**
 * Plan 05 A3: the AI fields a wrap-up carries, checked against the log's own facts — the analysis must be this call's
 * (else it is dropped, and so is "accepted"), and "accepted" holds only if the saved outcome is the analysis's hint.
 */
async function wrapUpAiFacts(tx: Tx, interactionId: string, ai: WrapUpAi, outcome: string): Promise<WrapUpAi> {
  const [analysis] = ai.analysisId ? await tx.select({ hint: callAnalyses.suggestedOutcome }).from(callAnalyses)
    .where(and(eq(callAnalyses.id, ai.analysisId), eq(callAnalyses.interactionId, interactionId))) : [];
  if (!analysis) return { analysisId: null, hintShown: false, hintAccepted: false, summaryInserted: false };
  return { analysisId: ai.analysisId, hintShown: ai.hintShown, hintAccepted: ai.hintShown && ai.hintAccepted && analysis.hint === outcome,
    summaryInserted: ai.summaryInserted };
}
/**
 * Plan 03 P2: the set follows the call's direction (`lib/outbound/outcomes.ts`). An outbound call's wrap-up may carry
 * "Mark the voicemail done" (`markDone`) for the call back it was; "Do not call" puts the number on the do-not-call
 * list in this same decision, so it is in force before the agent's next dial.
 *
 * Plan 03 P7: the set is the call's own (`lib/campaigns/outcome-sets.ts` `callOutcomeSet`): the version its attempt was
 * dialled under — a campaign's set, else the built-in outbound one — or the built-in inbound set. Its flags decide: an
 * opt-out outcome (the built-in "Do not call") puts the number on the do-not-call list — on a call from a lead, every
 * number of the lead — and a callback outcome may book a callback. The log names the set, its version and the flags as
 * they were. On a campaign call the lead's next call is then planned (`lib/campaigns/verdict.ts`).
 */
export type WrapUpResult = { status: "recorded"; markedDone?: string | null; suppressionId?: string | null; callbackId?: string | null;
  settledCallback?: string | null }
  | { status: "refused"; reason: "stale_session" | "not_your_call" | "wrong_outcome_set"; set?: "inbound" | "outbound" }
  // Review F4 M4: "Do not call this number" on a call whose caller withheld the number — there is nothing to add.
  | { status: "refused"; reason: "no_number_to_block" }
  | { status: "refused"; reason: "callback_refused"; detail: CallbackBookingRefusal };
/**
 * Plan 03 P5: a wrap-up may book a callback (`callback`: "Call back later", or an inbound "Follow up") — checked before
 * anything is written, so a time that can't be kept refuses the save and records nothing. The wrap-up of a call that
 * dialled a callback settles it: `markDone` (or a new booking on this call) closes it, otherwise it is due again.
 */
export async function wrapUp(owner: EngineLease, args: { userId: string; agentSessionId: string; generation: number; interactionId: string;
  outcome: string; note: string | null; markDone?: boolean; callback?: CallbackBooking; ai?: WrapUpAi;
  /** 8b-2 review I1: the set and version the agent picked from. Given, they must be the call's own — a copy of a built-in keeps
   * its codes and may change what they mean, so a code alone can't say which meaning she saw. Missing, the call's set must be a
   * built-in (an older console drew only those). */
  outcomeSetId?: string; outcomeSetVersion?: number;
  /** Review F4 M4: an inbound caller asked not to be called — their number goes on this client's do-not-call list
   * (`01` §1.1's agent opt-out). On an outbound call the outcome's own opt-out flag does this. */
  optOut?: boolean }): Promise<WrapUpResult> {
  return decide(owner, async d => {
    const { tx } = d;
    const [session] = await tx.select().from(agentSessions).where(eq(agentSessions.id, args.agentSessionId));
    if (!session || session.userId !== args.userId || session.state !== "active" || session.generation !== args.generation)
      return { status: "refused", reason: "stale_session" } as const;
    const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, args.interactionId));
    // Ruling I2 (stage 5c review): a colleague who only consulted (the caller never became hers) took no call and owes no wrap-up.
    const mine = interaction ? await tx.select({ id: legs.id }).from(legs).innerJoin(agentSessions, eq(agentSessions.id, legs.agentSessionId))
      .where(and(eq(legs.interactionId, interaction.id), eq(legs.role, "agent"), eq(agentSessions.userId, args.userId), sql`NOT ${consultOnlyLegSql(legs.id)}`))
      .orderBy(desc(legs.startedAt)).limit(1) : [];
    if (!interaction || !mine.length) return { status: "refused", reason: "not_your_call" } as const;
    const set = interaction.direction === "outbound" ? "outbound" : "inbound";
    const outcomes = await callOutcomeSet(tx, interaction);
    const found = findOutcome(outcomes.definition, args.outcome);
    if (!found) return { status: "refused", reason: "wrong_outcome_set", set } as const;
    if (args.outcomeSetId !== undefined && (args.outcomeSetId !== outcomes.id || args.outcomeSetVersion !== outcomes.version))
      return { status: "refused", reason: "wrong_outcome_set", set } as const;
    // An older console sends no set: it can only have drawn a built-in, so on a call whose own set is an admin's it fails safe
    // (refused, and the new console re-reads and names the set); on a built-in-set call it is taken as before.
    if (args.outcomeSetId === undefined && !outcomes.key) return { status: "refused", reason: "wrong_outcome_set", set } as const;
    // Review F4 M4: an inbound caller's "stop calling me" — the number they called from, read before anything is written.
    const [caller] = set === "inbound" && (args.optOut || found.def.flags.optOut) ? await tx.execute<{ e164: string | null }>(sql`SELECT e164
      FROM caller_numbers WHERE interaction_id = ${interaction.id} AND number_class = 'presented' AND e164 IS NOT NULL LIMIT 1`) : [];
    if (set === "inbound" && args.optOut && !caller?.e164) return { status: "refused", reason: "no_number_to_block" } as const;
    const booking = args.callback ? await checkBooking(d, interaction, found.def.flags.callback, args.callback) : null;
    if (booking && "refused" in booking) return { status: "refused", reason: "callback_refused", detail: booking.refused } as const;
    const scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
    const group = set === "outbound" ? found.group.code : null;
    // Plan 05 A3 (§2.5): what the AI draft did here — ids and booleans only. An analysis of another call is not kept.
    const ai = args.ai ? await wrapUpAiFacts(tx, interaction.id, args.ai, args.outcome) : null;
    await d.event("wrapup.recorded", { outcome: args.outcome, outcomeSet: outcomes.logName, outcomeSetId: outcomes.id, outcomeSetVersion: outcomes.version,
      flags: found.def.flags, ...(group ? { group } : {}), hasNote: args.note !== null,
      agentSessionId: session.id, legId: mine[0].id, ...(set === "outbound" ? { markDone: args.markDone === true } : {}), ...(ai ? { ai } : {}) },
      { ...scope, agentSessionGeneration: session.generation });
    // Stage 11 P0c (PD-2): the note is personal data (and may hold AI text), so it lives beside the log, where the
    // call's retention can delete it (0067); the event says only that there is one.
    if (args.note !== null) await tx.execute(sql`INSERT INTO wrapup_notes (event_id, interaction_id, tenant_id, note)
      SELECT id, interaction_id, tenant_id, ${args.note} FROM call_events WHERE decision_seq = ${d.seq} AND type = 'wrapup.recorded'`);
    const callbackId = booking ? await insertBooking(d, interaction, booking.plan, { userId: args.userId, note: args.note }) : null;
    if (set === "inbound") {
      // Review F4 M4: client-scoped, like an objection on an outbound call, in this decision — in force before any call back.
      const suppressionId = caller?.e164 ? await recordObjection(tx, { tenantId: interaction.tenantId, clientId: interaction.clientId, e164: caller.e164,
        userId: args.userId, interactionId: interaction.id }) : undefined;
      if (caller?.e164) await d.event("suppression.added", { suppressionId, already: suppressionId === null, source: "objection", userId: args.userId }, scope);
      return { status: "recorded", ...(callbackId ? { callbackId } : {}), ...(suppressionId !== undefined ? { suppressionId } : {}) } as const;
    }
    const [attempt] = await tx.select().from(outboundAttempts).where(eq(outboundAttempts.interactionId, interaction.id))
      .orderBy(desc(outboundAttempts.createdAt)).limit(1);
    if (attempt) await tx.update(outboundAttempts).set({ disposition: args.outcome }).where(eq(outboundAttempts.id, attempt.id));
    let suppressionId: string | null = null;
    if (found.def.flags.optOut && attempt) {
      // The number called first; on a call from a lead, every other number of the lead too — it is the person who asked.
      const others = attempt.source === "list" && attempt.sourceRef ? await tx.select({ e164: leadNumbers.e164 }).from(leadNumbers)
        .where(eq(leadNumbers.leadId, attempt.sourceRef)).orderBy(leadNumbers.position) : [];
      for (const e164 of [...new Set([attempt.toE164, ...others.map(n => n.e164)])]) {
        const id = await recordObjection(tx, { tenantId: interaction.tenantId, clientId: interaction.clientId, e164, userId: args.userId, interactionId: interaction.id });
        if (e164 === attempt.toE164) suppressionId = id;
        await d.event("suppression.added", { suppressionId: id, already: id === null, source: "objection", userId: args.userId,
          ...(e164 === attempt.toE164 ? {} : { leadNumber: true }) }, scope);
      }
    }
    const markedDone = args.markDone ? await doneByWrapUp(d, { outboundInteractionId: interaction.id, userId: args.userId, note: args.note, outcome: args.outcome }) : null;
    const settledCallback = await settleCallbackByWrapUp(d, { outboundInteractionId: interaction.id, userId: args.userId,
      done: args.markDone === true || !!callbackId, outcome: args.outcome });
    // Plan 03 P7: a campaign call — when is its lead called again?
    if (attempt?.campaignId) await planLeadAfterAttempt(d, attempt.id);
    return { status: "recorded", markedDone, suppressionId, ...(callbackId ? { callbackId } : {}), ...(settledCallback ? { settledCallback } : {}) } as const;
  });
}
