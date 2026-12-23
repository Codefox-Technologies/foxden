import { sql, type SQL } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { onLiveBoard, recordReadPredicate } from "@/lib/access/predicate";
import { rows, toDate, type Tx } from "@/lib/db/tx";
import { ident } from "../ddl/manager";
import { loadTypeDefs } from "../defs";
import type { Id } from "../types";

/**
 * Active clocks on records the reader can read, soonest deadline first. The read predicate is ANDed into
 * the query itself, so a clock on a hidden record contributes nothing: no row, no count. Archived records
 * are left out.
 */
export interface SlaQueueItem {
  clockId: Id;
  record: { id: Id; displayId: string; title: string; boardId: Id };
  policy: { id: Id; name: string };
  paused: boolean;
  pauseReason: string | null;
  response: QueueTarget | null;
  resolution: QueueTarget | null;
  /** The earliest pending deadline; null while paused. */
  nextDueAt: Date | null;
  /**
   * By the policy's own thresholds (`warnAt`): a running clock with a pending target that has passed one and
   * hasn't breached. A policy with no thresholds is never at risk, only breached.
   */
  atRisk: boolean;
}
export interface QueueTarget {
  state: "pending" | "met"; dueAt: Date | null; metAt: Date | null; breached: boolean;
  /** A warning threshold has passed for this target. */
  warned: boolean;
}

export async function listSlaQueue(tx: Tx, actor: Actor, opts: { boardId?: Id; limit?: number } = {}): Promise<SlaQueueItem[]> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const ws = actor.principal.workspaceId;
  const types = await rows<{ object_type_id: Id }>(tx, sql`
    SELECT DISTINCT object_type_id FROM sla_clock WHERE workspace_id = ${ws} AND state = 'active'`);
  if (!types.length) return [];
  const scope = await loadAccessScope(tx, actor);
  const parts: SQL[] = [];
  for (const t of types) {
    const defs = await loadTypeDefs(tx, t.object_type_id);
    parts.push(sql`
      SELECT c.*, p.name AS policy_name, r.title AS r_title, r.number::text AS r_number, r.board_id AS r_board, ${defs.numberPrefix}::text AS r_prefix
      FROM sla_clock c
      JOIN ${ident(defs.tableName)} r ON r.id = c.record_id
      JOIN sla_policy p ON p.id = c.policy_id
      WHERE c.workspace_id = ${ws} AND c.state = 'active' AND c.object_type_id = ${defs.id}
        AND r.archived_at IS NULL AND ${recordReadPredicate(scope, defs, "r")} AND ${onLiveBoard(scope, "r")}
        ${opts.boardId ? sql`AND r.board_id = ${opts.boardId}` : sql``}`);
  }
  const got = await rows<Record<string, unknown>>(tx, sql`
    WITH q AS (${sql.join(parts, sql` UNION ALL `)})
    SELECT q.*,
      LEAST(CASE WHEN q.response_state = 'pending' THEN q.response_due_at END,
            CASE WHEN q.resolution_state = 'pending' THEN q.resolution_due_at END) AS next_due,
      EXISTS (SELECT 1 FROM sla_breach b WHERE b.clock_id = q.id AND b.target = 'response' AND b.generation = q.response_generation) AS response_breached,
      EXISTS (SELECT 1 FROM sla_breach b WHERE b.clock_id = q.id AND b.target = 'resolution' AND b.generation = q.resolution_generation) AS resolution_breached,
      EXISTS (SELECT 1 FROM sla_notice n WHERE n.clock_id = q.id AND n.target = 'response' AND n.generation = q.response_generation AND n.threshold < 1000) AS response_warned,
      EXISTS (SELECT 1 FROM sla_notice n WHERE n.clock_id = q.id AND n.target = 'resolution' AND n.generation = q.resolution_generation AND n.threshold < 1000) AS resolution_warned
    FROM q
    ORDER BY next_due ASC NULLS LAST, q.started_at, q.id
    LIMIT ${limit}`);
  const target = (r: Record<string, unknown>, t: "response" | "resolution"): QueueTarget | null => r[`${t}_state`] ? {
    state: r[`${t}_state`] as QueueTarget["state"], dueAt: toDate(r[`${t}_due_at`]), metAt: toDate(r[`${t}_met_at`]), breached: r[`${t}_breached`] as boolean,
    warned: r[`${t}_warned`] as boolean,
  } : null;
  return got.map((r) => {
    const response = target(r, "response"), resolution = target(r, "resolution");
    const paused = (r.waiting_stage as boolean) || (r.manual_pause as boolean);
    return {
    clockId: r.id as Id,
    record: { id: r.record_id as Id, displayId: `${r.r_prefix}-${r.r_number}`, title: r.r_title as string, boardId: r.r_board as Id },
    policy: { id: r.policy_id as Id, name: r.policy_name as string },
    paused,
    pauseReason: (r.pause_reason as string | null) ?? null,
    response,
    resolution,
    nextDueAt: toDate(r.next_due),
    atRisk: !paused && [response, resolution].some((t) => t?.state === "pending" && t.warned && !t.breached),
    };
  });
}
