import { and, eq, sql } from "drizzle-orm";
import { logAccess, type RequestMeta } from "@/lib/admin/access-log";
import { db } from "@/lib/db/client";
import { interactions } from "@/lib/db/schema/engine";
import { offerAssignments } from "@/lib/db/schema/hold-transfer";
import { queueVisits } from "@/lib/db/schema/never-stranded";
import { agentSessions, tenants } from "@/lib/db/schema/scope";
import { newId } from "@/lib/ids";
import { decide, type Decision } from "./decide";
import type { EngineLease } from "./lease";
import { tickItem } from "./tick-item";
import { departingAgentSql } from "./reattach";
import { externalPresentSql } from "./external-transfer";
import { agentStateSql, type AgentState } from "./transfer";
import { assignedElsewhereSql } from "@/lib/agent/session";
import { ASSIGN_DELIVERED_SECONDS, ASSIGN_UNDELIVERED_SECONDS, classifyMiss, isPriority, type DirectedKind } from "./assign-rules";

/**
 * The lead's queue control and missed-offer → away (plan 04 Phase 1; `02` MS-1 … MS-6).
 *
 * **Assign / Take call** (`assignWaiting`, `pullWaiting`): one decision each. A waiting caller — a live call with a
 * waiting queue visit inside max wait, its customer confirmed in the room, no agent in it or joining, no transfer open —
 * is offered to one named agent (`assign`) or to the lead's own console (`pull`, which the console takes at once, as a
 * returned transfer is). The target must be `available` as the transfer picker reads it (`agentStateSql`): signed in,
 * polling, on no call, joining none, in no wrap-up and holding no other directed offer — so an agent whose phone line
 * dropped (the watchdog clears the heartbeat) or who is on an outbound call is refused, as is one who is Away. A new
 * assignment of the same call replaces the open one. Each writes `offer_group.opened` and its access-log row.
 *
 * While open, the call is offered to its target only (`listOffers`), and the target's offers poll stamps
 * `delivered_at`. `sweepAssignments` lapses it 10 s after it was made if never delivered, 15 s after delivery
 * otherwise, and the caller goes back to everyone; it is cancelled outright when the caller leaves the queue (answered,
 * max wait, hung up) or the target's session ends. Max wait is untouched: it still times an assigned caller out.
 *
 * **Misses** (`countMiss`): only MS-2 family 8 counts — a directed offer delivered and not taken (an assignment's
 * lapse here; a direct transfer's alerting timeout in `transfer.ts`). Undelivered (family 7), declined, cancelled and
 * every broadcast offer never do (MS-3, MS-6). At the tenant's limit (MS-4, default 2) the session is Away (missed
 * calls): `agent.miss_counted`, `agent.status_changed{to: away}` and `alert.raised{kind: missed_offers, audience:
 * lead}`, and it is offered nothing new until it comes back.
 *
 * **Resets** (MS-5): a confirmed join to a caller (`resetMissesOnConnect`), the agent's "I'm back" or a lead's reset
 * (`clearAway`), or a fresh session — a Go available, not a reload, which carries the counter over (`claimSession`).
 *
 * **Priority** (`setPriority`): Normal 0, High 50, Urgent 100 on the waiting visit; offers order by it, then by the
 * age the visit keeps.
 */

export type AssignRefusal = "not_found" | "not_waiting" | "past_max_wait" | "target_offline" | "target_busy" | "target_away";
export type AssignResult = { status: "assigned"; assignmentId: string } | { status: "refused"; reason: AssignRefusal };
export type PriorityResult = { status: "set"; priority: number } | { status: "refused"; reason: "not_found" | "not_waiting" | "invalid_priority" };
type Meta = RequestMeta;

/** Why this visit's caller cannot be handed to anyone now, or null when they can (the decision's own read, locked). */
async function notAssignable(d: Decision, visitId: string): Promise<{ reason: AssignRefusal } | { visit: typeof queueVisits.$inferSelect; interaction: typeof interactions.$inferSelect }> {
  const [visit] = await d.tx.select().from(queueVisits).where(eq(queueVisits.id, visitId)).for("update");
  if (!visit) return { reason: "not_found" };
  const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, visit.interactionId)).for("update");
  if (!interaction) return { reason: "not_found" };
  if (interaction.state !== "live" || visit.state !== "waiting") return { reason: "not_waiting" };
  const [row] = await d.tx.execute<{ late: boolean; waiting: boolean }>(sql`SELECT
      ${visit.enteredAt.toISOString()}::timestamptz + ${visit.maxWaitSeconds} * interval '1 second' <= clock_timestamp() AS late,
      ${waitingForAnAgentSql(interaction.id, interaction.routingGeneration)} AS waiting`);
  if (row.late) return { reason: "past_max_wait" };
  return row.waiting ? { visit, interaction } : { reason: "not_waiting" };
}

/**
 * A live call whose caller is in the room waiting for an agent: the customer confirmed (`effected`), no agent admitted
 * at the current routing generation nor still leaving, nobody joining on an unspent token, no external party, no
 * transfer or return open. The same facts `listOffers` offers a call on.
 */
export const waitingForAnAgentSql = (interactionId: unknown, routingGeneration: unknown) => sql`EXISTS (SELECT 1 FROM media_sessions m
    JOIN legs l ON l.interaction_id = m.interaction_id AND l.role = 'customer' AND l.state <> 'ended'
    JOIN admissions ca ON ca.leg_id = l.id AND ca.state = 'admitted'
    JOIN operations op ON op.id = ca.operation_id AND op.state = 'effected'
  WHERE m.interaction_id = ${interactionId} AND m.kind = 'main-customer' AND m.state = 'open'
    AND NOT EXISTS (SELECT 1 FROM admissions a WHERE a.media_session_id = m.id AND a.role = 'agent' AND a.state = 'admitted'
      AND a.routing_generation = ${routingGeneration})
    AND NOT ${departingAgentSql(sql`m.id`)} AND NOT ${externalPresentSql(sql`m.id`)})
  AND NOT EXISTS (SELECT 1 FROM join_tokens jt WHERE jt.interaction_id = ${interactionId} AND jt.used_at IS NULL AND jt.expires_at > clock_timestamp())
  AND NOT EXISTS (SELECT 1 FROM transfers t WHERE t.interaction_id = ${interactionId}
    AND (t.state IN ('offered', 'accepted') OR t.return_state IN ('offered', 'accepted')))`;

/** The target's current session, if they may be handed a caller now; otherwise why not. */
async function targetSession(d: Decision, userId: string, tenantId: string): Promise<{ reason: AssignRefusal } | { session: typeof agentSessions.$inferSelect }> {
  const [session] = await d.tx.execute<{ id: string }>(sql`SELECT s.id FROM agent_sessions s JOIN users u ON u.id = s.user_id
    WHERE s.user_id = ${userId} AND s.state = 'active' AND s.tenant_id = ${tenantId} AND u.deactivated_at IS NULL`);
  if (!session) return { reason: "target_offline" };
  const [locked] = await d.tx.select().from(agentSessions).where(eq(agentSessions.id, session.id)).for("update");
  if (locked.awaySince) return { reason: "target_away" };
  const [row] = await d.tx.execute<{ state: AgentState }>(sql`SELECT ${agentStateSql(userId)} AS state`);
  if (row.state === "available") return { session: locked };
  return { reason: row.state === "busy" ? "target_busy" : row.state === "away" ? "target_away" : "target_offline" };
}

async function openAssignment(d: Decision, interactionId: string) {
  const [open] = await d.tx.select().from(offerAssignments).where(and(eq(offerAssignments.interactionId, interactionId),
    eq(offerAssignments.state, "offered"))).for("update");
  return open;
}
const scopeOf = (row: { tenantId: string; clientId: string; interactionId: string }) =>
  ({ tenantId: row.tenantId, clientId: row.clientId, interactionId: row.interactionId });

async function direct(owner: EngineLease, kind: "assign" | "pull", args: { visitId: string; targetUserId: string; byUserId: string } & Meta): Promise<AssignResult> {
  return decide(owner, async d => {
    const waiting = await notAssignable(d, args.visitId);
    if ("reason" in waiting) return { status: "refused", reason: waiting.reason } as const;
    const { visit, interaction } = waiting;
    const open = await openAssignment(d, interaction.id);
    // Asked again for the same person: the open offer stands (its timer is not restarted).
    if (open && open.targetUserId === args.targetUserId && open.kind === kind) return { status: "assigned", assignmentId: open.id } as const;
    const target = await targetSession(d, args.targetUserId, interaction.tenantId);
    if ("reason" in target) return { status: "refused", reason: target.reason } as const;
    const scope = scopeOf({ ...interaction, interactionId: interaction.id });
    if (open) await close(d, open, "cancelled", { reason: "replaced" });
    const id = newId("oas");
    await d.tx.insert(offerAssignments).values({ id, ...scope, visitId: visit.id, targetUserId: args.targetUserId, targetSessionId: target.session.id,
      byUserId: args.byUserId, kind, createdAt: sql`clock_timestamp()` });
    await d.event("offer_group.opened", { kind, assignmentId: id, visitId: visit.id, targetUserId: args.targetUserId, targetSessionId: target.session.id,
      byUserId: args.byUserId, replaced: open?.id ?? null, undeliveredSeconds: ASSIGN_UNDELIVERED_SECONDS, deliveredSeconds: ASSIGN_DELIVERED_SECONDS },
      { ...scope, routingGeneration: interaction.routingGeneration });
    await logAccess(d.tx, { userId: args.byUserId, action: kind === "assign" ? "lead.assign" : "lead.pull", subject: `interaction:${interaction.id}`,
      meta: { ip: args.ip, userAgent: args.userAgent }, detail: { assignmentId: id, visitId: visit.id, targetUserId: args.targetUserId } });
    return { status: "assigned", assignmentId: id } as const;
  });
}

/** Assign…: offer this waiting caller to one named agent. */
export async function assignWaiting(owner: EngineLease, args: { visitId: string; userId: string; byUserId: string } & Meta): Promise<AssignResult> {
  return direct(owner, "assign", { visitId: args.visitId, targetUserId: args.userId, byUserId: args.byUserId, ip: args.ip, userAgent: args.userAgent });
}
/** Take call: offer this waiting caller to the lead's own console, which takes it at once. */
export async function pullWaiting(owner: EngineLease, args: { visitId: string; byUserId: string } & Meta): Promise<AssignResult> {
  return direct(owner, "pull", { visitId: args.visitId, targetUserId: args.byUserId, byUserId: args.byUserId, ip: args.ip, userAgent: args.userAgent });
}

/** Priority: Normal 0, High 50 or Urgent 100 on a waiting caller's visit. */
export async function setPriority(owner: EngineLease, args: { visitId: string; priority: number; byUserId: string } & Meta): Promise<PriorityResult> {
  if (!isPriority(args.priority)) return { status: "refused", reason: "invalid_priority" };
  return decide(owner, async d => {
    const [visit] = await d.tx.select().from(queueVisits).where(eq(queueVisits.id, args.visitId)).for("update");
    if (!visit) return { status: "refused", reason: "not_found" } as const;
    const [interaction] = await d.tx.select({ state: interactions.state }).from(interactions).where(eq(interactions.id, visit.interactionId));
    if (visit.state !== "waiting" || interaction?.state !== "live") return { status: "refused", reason: "not_waiting" } as const;
    if (visit.priority === args.priority) return { status: "set", priority: visit.priority } as const;
    await d.tx.update(queueVisits).set({ priority: args.priority }).where(eq(queueVisits.id, visit.id));
    await d.event("queue.priority_changed", { visitId: visit.id, from: visit.priority, to: args.priority, byUserId: args.byUserId }, scopeOf(visit));
    await logAccess(d.tx, { userId: args.byUserId, action: "lead.priority", subject: `interaction:${visit.interactionId}`,
      meta: { ip: args.ip, userAgent: args.userAgent }, detail: { visitId: visit.id, from: visit.priority, to: args.priority } });
    return { status: "set", priority: args.priority } as const;
  });
}

type Assignment = typeof offerAssignments.$inferSelect;
type Close = "accepted" | "expired" | "declined" | "cancelled";
async function close(d: Decision, a: Assignment, state: Close, detail: { reason?: string; missFamily?: 7 | 8 | null } = {}): Promise<void> {
  await d.tx.update(offerAssignments).set({ state, resolvedAt: sql`clock_timestamp()`, missFamily: detail.missFamily ?? null,
    ...(state === "accepted" && !a.deliveredAt ? { deliveredAt: sql`clock_timestamp()` } : {}) }).where(eq(offerAssignments.id, a.id));
  await d.event("offer_group.closed", { kind: a.kind, assignmentId: a.id, visitId: a.visitId, targetUserId: a.targetUserId, state,
    reason: detail.reason ?? null, missFamily: detail.missFamily ?? null, delivered: !!a.deliveredAt || state === "accepted" }, scopeOf(a));
}

/**
 * Called from the accept decision: may THIS user take this call, given a lead's assignment of it? Only its target
 * may; their accept closes it `accepted`, and while their browser is joining nobody else may either. No assignment:
 * anyone the offer list shows it to.
 */
export async function assignmentAdmitsAccept(d: Decision, interactionId: string, userId: string): Promise<boolean> {
  const open = await openAssignment(d, interactionId);
  if (!open) {
    // Its target accepted and is still joining: nobody else takes it meanwhile (the offer list hides it too).
    const [held] = await d.tx.execute<{ yes: boolean }>(sql`SELECT ${assignedElsewhereSql(interactionId, userId)} AS yes`);
    return held.yes !== true;
  }
  if (open.targetUserId !== userId) return false;
  await close(d, open, "accepted");
  return true;
}

/** The target declined it: not a miss (MS-3), and the caller goes back to everyone. */
export async function declineAssignment(d: Decision, interactionId: string, userId: string): Promise<boolean> {
  const open = await openAssignment(d, interactionId);
  if (!open || open.targetUserId !== userId) return false;
  await close(d, open, "declined");
  return true;
}

const dueSql = sql`(i.state <> 'live' OR v.state <> 'waiting' OR s.state IS DISTINCT FROM 'active'
  OR (a.delivered_at IS NULL AND a.created_at + ${ASSIGN_UNDELIVERED_SECONDS} * interval '1 second' <= clock_timestamp())
  OR a.delivered_at + ${ASSIGN_DELIVERED_SECONDS} * interval '1 second' <= clock_timestamp())`;

/** The engine tick: every open assignment that lapsed, whose caller left the queue, or whose target's session ended. */
export async function sweepAssignments(owner: EngineLease): Promise<void> {
  const due = await db.execute<{ id: string }>(sql`SELECT a.id FROM offer_assignments a JOIN interactions i ON i.id = a.interaction_id
    JOIN queue_visits v ON v.id = a.visit_id LEFT JOIN agent_sessions s ON s.id = a.target_session_id
    WHERE a.state = 'offered' AND ${dueSql} ORDER BY a.created_at LIMIT 50`);
  for (const row of due) await tickItem(owner, "assignment", row.id, () => decide(owner, d => resolveDue(d, row.id)));
}

async function resolveDue(d: Decision, assignmentId: string): Promise<void> {
  const [a] = await d.tx.select().from(offerAssignments).where(eq(offerAssignments.id, assignmentId)).for("update");
  if (!a || a.state !== "offered") return;
  // Re-read under the lock: an accept may have landed since the scan.
  const [row] = await d.tx.execute<{ due: boolean; left: boolean; gone: boolean }>(sql`SELECT ${dueSql} AS due,
    (i.state <> 'live' OR v.state <> 'waiting') AS left, s.state IS DISTINCT FROM 'active' AS gone
    FROM offer_assignments a JOIN interactions i ON i.id = a.interaction_id JOIN queue_visits v ON v.id = a.visit_id
    LEFT JOIN agent_sessions s ON s.id = a.target_session_id WHERE a.id = ${assignmentId}`);
  if (!row?.due) return;
  if (row.left) return close(d, a, "cancelled", { reason: "left-queue" });
  if (row.gone) return close(d, a, "cancelled", { reason: "session-ended" });
  const { family, miss } = classifyMiss({ kind: a.kind as DirectedKind, end: "lapsed", delivered: !!a.deliveredAt });
  await close(d, a, "expired", { reason: "lapsed", missFamily: family });
  if (miss) await countMiss(d, a.targetSessionId, { interactionId: a.interactionId, assignmentId: a.id });
}

/**
 * MS-2 family 8 for this session: one more genuine miss, and Away (missed calls) at the tenant's limit (MS-4) with the
 * lead's alert. A session no longer current, or already Away, is not counted.
 */
export async function countMiss(d: Decision, agentSessionId: string, cause: { interactionId: string; assignmentId?: string; transferId?: string; consultId?: string }): Promise<void> {
  const [s] = await d.tx.select().from(agentSessions).where(eq(agentSessions.id, agentSessionId)).for("update");
  if (!s || s.state !== "active" || s.awaySince) return;
  const [tenant] = await d.tx.select({ limit: tenants.missedOfferLimit }).from(tenants).where(eq(tenants.id, s.tenantId));
  const misses = s.consecutiveMisses + 1, limit = tenant?.limit ?? 2;
  const [i] = await d.tx.select({ clientId: interactions.clientId }).from(interactions).where(eq(interactions.id, cause.interactionId));
  const scope = { tenantId: s.tenantId, ...(i ? { clientId: i.clientId, interactionId: cause.interactionId } : {}), agentSessionGeneration: s.generation };
  await d.event("agent.miss_counted", { agentSessionId: s.id, userId: s.userId, misses, limit, family: 8, ...cause }, scope);
  if (misses < limit) {
    await d.tx.update(agentSessions).set({ consecutiveMisses: misses }).where(eq(agentSessions.id, s.id));
    return;
  }
  const [at] = await d.tx.execute<{ now: Date }>(sql`SELECT clock_timestamp() AS now`);
  await d.tx.update(agentSessions).set({ consecutiveMisses: misses, awayReason: "missed-offers", awaySince: new Date(at.now) }).where(eq(agentSessions.id, s.id));
  await d.event("agent.status_changed", { agentSessionId: s.id, userId: s.userId, from: "available", to: "away", reason: "missed-offers", misses }, scope);
  await d.event("alert.raised", { kind: "missed_offers", audience: "lead", userId: s.userId, agentSessionId: s.id, misses }, scope);
}

/** MS-5 (1): a confirmed join to a caller resets this session's counter. Away stays until the agent or a lead clears it. */
export async function resetMissesOnConnect(d: Decision, agentSessionId: string | null, scope: { clientId: string; interactionId: string }): Promise<void> {
  if (!agentSessionId) return;
  const [s] = await d.tx.select().from(agentSessions).where(eq(agentSessions.id, agentSessionId)).for("update");
  if (!s || s.consecutiveMisses === 0) return;
  await d.tx.update(agentSessions).set({ consecutiveMisses: 0 }).where(eq(agentSessions.id, s.id));
  await d.event("agent.misses_reset", { agentSessionId: s.id, userId: s.userId, was: s.consecutiveMisses, cause: "connected" },
    { tenantId: s.tenantId, ...scope, agentSessionGeneration: s.generation });
}

/**
 * MS-5 (2) and (4): the agent's one key, "I'm back", from their current session — or a lead's reset of the agent's
 * current session. Either clears Away (missed calls) and the counter. Idempotent: nothing to clear is still `back`.
 */
export type BackResult = { status: "back"; wasAway: boolean } | { status: "refused"; reason: "stale_session" | "not_signed_in" };
export async function clearAway(owner: EngineLease, args: { by: "agent"; userId: string; agentSessionId: string; generation: number }
  | ({ by: "lead"; userId: string; byUserId: string } & Meta)): Promise<BackResult> {
  return decide(owner, async d => {
    const [s] = args.by === "agent"
      ? await d.tx.select().from(agentSessions).where(eq(agentSessions.id, args.agentSessionId)).for("update")
      : await d.tx.select().from(agentSessions).where(and(eq(agentSessions.userId, args.userId), eq(agentSessions.state, "active"))).for("update");
    if (!s || s.state !== "active" || s.userId !== args.userId || (args.by === "agent" && s.generation !== args.generation))
      return { status: "refused", reason: args.by === "agent" ? "stale_session" : "not_signed_in" } as const;
    const wasAway = !!s.awaySince;
    if (!wasAway && s.consecutiveMisses === 0) return { status: "back", wasAway } as const;
    await d.tx.update(agentSessions).set({ consecutiveMisses: 0, awayReason: null, awaySince: null }).where(eq(agentSessions.id, s.id));
    const byUserId = args.by === "lead" ? args.byUserId : s.userId;
    const scope = { tenantId: s.tenantId, agentSessionGeneration: s.generation };
    if (wasAway) await d.event("agent.status_changed", { agentSessionId: s.id, userId: s.userId, from: "away", to: "available", reason: args.by === "agent" ? "back" : "lead-reset", byUserId }, scope);
    else await d.event("agent.misses_reset", { agentSessionId: s.id, userId: s.userId, was: s.consecutiveMisses, cause: "lead-reset", byUserId }, scope);
    if (args.by === "lead") await logAccess(d.tx, { userId: args.byUserId, action: "lead.reset_away", subject: `user:${s.userId}`,
      meta: { ip: args.ip, userAgent: args.userAgent }, detail: { agentSessionId: s.id, wasAway, misses: s.consecutiveMisses } });
    return { status: "back", wasAway } as const;
  });
}

/**
 * A lead acknowledges an alert (`alert.raised`, any audience): `alert.acknowledged` and an access-log row, in one
 * decision. Idempotent: an alert already acknowledged is answered with who did it, and nothing is written again.
 */
export type AckResult = { status: "acknowledged"; already: boolean } | { status: "refused"; reason: "not_found" };
export async function acknowledgeAlert(owner: EngineLease, args: { eventId: string; byUserId: string } & Meta): Promise<AckResult> {
  return decide(owner, async d => {
    const [alert] = await d.tx.execute<{ id: string; tenant_id: string | null; client_id: string | null; interaction_id: string | null; kind: string | null }>(sql`
      SELECT id, tenant_id, client_id, interaction_id, payload->>'kind' AS kind FROM call_events WHERE id = ${args.eventId} AND type = 'alert.raised'`);
    if (!alert) return { status: "refused", reason: "not_found" } as const;
    const [done] = await d.tx.execute(sql`SELECT 1 FROM call_events WHERE type = 'alert.acknowledged' AND payload->>'eventId' = ${alert.id} LIMIT 1`);
    if (done) return { status: "acknowledged", already: true } as const;
    await d.event("alert.acknowledged", { eventId: alert.id, kind: alert.kind, byUserId: args.byUserId },
      { ...(alert.tenant_id ? { tenantId: alert.tenant_id } : {}), ...(alert.client_id ? { clientId: alert.client_id } : {}),
        ...(alert.interaction_id ? { interactionId: alert.interaction_id } : {}) });
    await logAccess(d.tx, { userId: args.byUserId, action: "lead.alert_ack", subject: `event:${alert.id}`,
      meta: { ip: args.ip, userAgent: args.userAgent }, detail: { kind: alert.kind } });
    return { status: "acknowledged", already: false } as const;
  });
}
