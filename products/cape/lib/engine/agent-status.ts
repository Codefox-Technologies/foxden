import { and, eq, sql } from "drizzle-orm";
import { logAccess, type RequestMeta } from "@/lib/admin/access-log";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { agentSessions } from "@/lib/db/schema/scope";
import { decide } from "./decide";
import type { EngineLease } from "./lease";
import { tickItem } from "./tick-item";
import { supersedeAgentLegs } from "./reattach";
import { agentBusySql } from "./transfer";
import { endSupervisionsOfLead } from "./supervise";
import { canLead } from "@/lib/auth/roles";

/**
 * A lead's forced status and an admin's deactivation (`03` §2.7; `00` §5 M1
 * team-lead column "forced status with reason"). Both end the agent's console
 * session, and a session is the engine's authority (GEN-1, SP-3), so both are
 * leased decisions like `claimSession`. A forced offline records its reason
 * and lead on the ended session (0017), so the console's next request is
 * refused `forced_offline` with them rather than `stale_session`, which stays
 * the answer for a console replaced by a newer one.
 *
 * **Forced offline is queued while the agent is on a call** (`03` §2.7;
 * founder decision). "On a call" is an admitted agent leg of this
 * session in a live call, or an accepted offer still joining (an unspent join
 * token). The request is recorded on the session (0016) and the engine's tick
 * ends it once the agent is no longer busy — the call, its wrap-up (recorded,
 * or its grace run out) and any transfer or return reservation behind it; a
 * pending agent takes no new work meanwhile. A session in wrap-up but not on a
 * call is ended at once, as before. The reason and the lead are in the event,
 * and the request's access-log row commits in the same decision (DI A4).
 *
 * Deactivation does not wait for a call to end: the account is switched off,
 * so its session ends and any live leg is superseded exactly as a newer
 * console would supersede it (the customer is held for re-attach, `B6` A1).
 */
export const onCallSql = (agentSessionId: unknown) => sql`(EXISTS (SELECT 1 FROM admissions a JOIN legs l ON l.id = a.leg_id
    JOIN interactions i ON i.id = a.interaction_id
    WHERE l.agent_session_id = ${agentSessionId} AND a.role = 'agent' AND a.state = 'admitted' AND i.state = 'live' AND l.state <> 'ended')
  OR EXISTS (SELECT 1 FROM join_tokens jt WHERE jt.agent_session_id = ${agentSessionId} AND jt.used_at IS NULL AND jt.expires_at > clock_timestamp()))`;

export type ForceOfflineResult = { status: "ended"; agentSessionId: string } | { status: "pending"; agentSessionId: string }
  | { status: "refused"; reason: "already_offline" };

export async function forceOffline(owner: EngineLease, args: { userId: string; byUserId: string; reason: string } & RequestMeta): Promise<ForceOfflineResult> {
  return decide(owner, async d => {
    const { tx } = d;
    const [session] = await tx.select().from(agentSessions).where(and(eq(agentSessions.userId, args.userId), eq(agentSessions.state, "active"))).for("update");
    if (!session) return { status: "refused", reason: "already_offline" } as const;
    const [busy] = await tx.execute<{ yes: boolean }>(sql`SELECT ${onCallSql(session.id)} AS yes`);
    if (busy.yes) {
      // Idempotent: a request already pending is not rewritten, re-announced or logged again.
      if (session.pendingOfflineAt) return { status: "pending", agentSessionId: session.id } as const;
      await tx.update(agentSessions).set({ pendingOfflineAt: sql`clock_timestamp()`, pendingOfflineReason: args.reason, pendingOfflineBy: args.byUserId })
        .where(eq(agentSessions.id, session.id));
      await d.event("agent.offline_requested", { agentSessionId: session.id, userId: args.userId, byUserId: args.byUserId, reason: args.reason },
        { tenantId: session.tenantId, agentSessionGeneration: session.generation });
      await logAccess(tx, { userId: args.byUserId, action: "lead.force_offline", subject: `user:${args.userId}`,
        meta: { ip: args.ip, userAgent: args.userAgent }, detail: { reason: args.reason, agentSessionId: session.id, pending: true } });
      return { status: "pending", agentSessionId: session.id } as const;
    }
    await tx.update(agentSessions).set({ state: "ended", endedAt: sql`clock_timestamp()`, forcedOfflineReason: args.reason, forcedOfflineBy: args.byUserId })
      .where(eq(agentSessions.id, session.id));
    await d.event("agent.forced_offline", { agentSessionId: session.id, userId: args.userId, byUserId: args.byUserId, reason: args.reason },
      { tenantId: session.tenantId, agentSessionGeneration: session.generation });
    // DI A4: the lead's access-log row commits with the change, so a lost
    // reply (or a route that dies after the RPC) cannot leave it unlogged.
    await logAccess(tx, { userId: args.byUserId, action: "lead.force_offline", subject: `user:${args.userId}`,
      meta: { ip: args.ip, userAgent: args.userAgent }, detail: { reason: args.reason, agentSessionId: session.id } });
    return { status: "ended", agentSessionId: session.id } as const;
  });
}

/** Ends the console sessions of a user whose account is switched off, and
 * only such a user's. `byUserId` is the admin whose request asked; the
 * worker's sweep (below) passes null. 5e review M5: a user who is on but no
 * longer a lead (demoted) has her monitoring ended here instead, in the
 * admin's same request — the sweep is only the backstop. */
export async function endDeactivatedSessions(owner: EngineLease, args: { userId: string; byUserId: string | null }): Promise<{ ended: string[] }> {
  return decide(owner, async d => {
    const { tx } = d;
    // Shares the row the admin's PATCH updates: a reactivation racing this is either before it or after it.
    const [user] = await tx.select().from(users).where(eq(users.id, args.userId)).for("share");
    if (user && !user.deactivatedAt && !canLead(user)) await endSupervisionsOfLead(d, args.userId, "no longer a lead");
    if (!user?.deactivatedAt) return { ended: [] };
    // Stage 5e (CV-3: immediate): a lead switched off stops monitoring in this decision — her leg ended, her session over.
    await endSupervisionsOfLead(d, args.userId, "deactivated");
    const live = await tx.select().from(agentSessions).where(and(eq(agentSessions.userId, args.userId), eq(agentSessions.state, "active"))).for("update");
    for (const session of live) {
      await tx.update(agentSessions).set({ state: "ended", endedAt: sql`clock_timestamp()` }).where(eq(agentSessions.id, session.id));
      await supersedeAgentLegs(d, session.id);
      await d.event("agent.session_ended", { agentSessionId: session.id, userId: args.userId, byUserId: args.byUserId, cause: "deactivated" },
        { tenantId: session.tenantId, agentSessionGeneration: session.generation });
    }
    return { ended: live.map(s => s.id) };
  });
}

/**
 * DI A2: deactivation's teardown is durable. The admin route asks the engine
 * at once, but that RPC can fail after the deactivation committed, and a live
 * voice leg does not need the deleted login cookie. So the worker also sweeps
 * every active session owned by a deactivated user, as a background pass
 * beside the tick (like the reconciler), and ends it exactly as the RPC would.
 */
export async function sweepDeactivatedSessions(owner: EngineLease, opts: { stopped?: () => boolean } = {}): Promise<{ ended: string[] }> {
  const rows = await db.execute<{ user_id: string }>(sql`SELECT DISTINCT s.user_id FROM agent_sessions s JOIN users u ON u.id = s.user_id
    WHERE s.state = 'active' AND u.deactivated_at IS NOT NULL ORDER BY s.user_id LIMIT 50`);
  const ended: string[] = [];
  for (const row of rows) {
    if (opts.stopped?.()) break;
    ended.push(...(await endDeactivatedSessions(owner, { userId: row.user_id, byUserId: null })).ended);
  }
  return { ended };
}

/** A queued forced offline, as the lead's list and the agent's console show it. */
export interface PendingOffline { reason: string; byName: string }
/** The `pendingOffline` of this user's current console session, as JSON (or null). */
export const pendingOfflineJsonSql = (userColumn: unknown) => sql<PendingOffline | null>`(SELECT json_build_object('reason', ps.pending_offline_reason,
  'byName', COALESCE(NULLIF(pb.name, ''), pb.email)) FROM agent_sessions ps JOIN users pb ON pb.id = ps.pending_offline_by
  WHERE ps.user_id = ${userColumn} AND ps.state = 'active' AND ps.pending_offline_at IS NOT NULL)`;
/** While a forced offline is pending the agent takes no new work — only what is
 * already theirs: a re-attach to their own call, or a transfer to or back to them. */
export const ownWorkSql = (interactionId: unknown, userId: unknown) => sql`(EXISTS (SELECT 1 FROM transfers ot WHERE ot.interaction_id = ${interactionId}
    AND ((ot.state IN ('offered', 'accepted') AND ot.target_user_id = ${userId}) OR (ot.return_state IN ('offered', 'accepted') AND ot.from_user_id = ${userId})))
  OR EXISTS (SELECT 1 FROM legs ol JOIN agent_sessions os ON os.id = ol.agent_session_id WHERE ol.interaction_id = ${interactionId} AND ol.role = 'agent'
    AND os.user_id = ${userId} AND NOT EXISTS (SELECT 1 FROM transfers ft WHERE ft.from_leg_id = ol.id)))`;
export const pendingOfflineSql = (userId: unknown) => sql`EXISTS (SELECT 1 FROM agent_sessions ps WHERE ps.user_id = ${userId}
  AND ps.state = 'active' AND ps.pending_offline_at IS NOT NULL)`;

/**
 * The engine's tick: every queued forced offline whose agent is no longer busy
 * (`agentBusySql`, the transfer picker's test: no call, no joining offer, no
 * wrap-up, no transfer or return reservation) ends its session, re-checked
 * under the session's lock.
 */
export async function applyPendingOffline(owner: EngineLease): Promise<{ ended: string[] }> {
  const due = await db.execute<{ id: string }>(sql`SELECT s.id FROM agent_sessions s WHERE s.state = 'active' AND s.pending_offline_at IS NOT NULL
    AND NOT ${agentBusySql(sql`s.user_id`)} ORDER BY s.pending_offline_at LIMIT 50`);
  const ended: string[] = [];
  for (const row of due) await tickItem(owner, "pending-offline", row.id, async () => {
    const id = await decide(owner, async d => {
      const [session] = await d.tx.select().from(agentSessions).where(eq(agentSessions.id, row.id)).for("update");
      if (!session || session.state !== "active" || !session.pendingOfflineAt) return null;
      const [busy] = await d.tx.execute<{ yes: boolean }>(sql`SELECT ${agentBusySql(session.userId)} AS yes`);
      if (busy.yes) return null;
      await d.tx.update(agentSessions).set({ state: "ended", endedAt: sql`clock_timestamp()`,
        forcedOfflineReason: session.pendingOfflineReason, forcedOfflineBy: session.pendingOfflineBy }).where(eq(agentSessions.id, session.id));
      await d.event("agent.forced_offline", { agentSessionId: session.id, userId: session.userId, byUserId: session.pendingOfflineBy,
        reason: session.pendingOfflineReason, queued: true }, { tenantId: session.tenantId, agentSessionGeneration: session.generation });
      return session.id;
    });
    if (id) ended.push(id);
  });
  return { ended };
}
