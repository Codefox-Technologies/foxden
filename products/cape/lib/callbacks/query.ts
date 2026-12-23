import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { displayCallerNumber } from "@/lib/calls/display";
import type { CallbackRow } from "@/lib/outbound/callbacks";
import { DONE_DAYS } from "@/lib/worklist/query";
import { savedContactSql, type SavedContact } from "@/lib/contacts/saved";

/**
 * `mine`: her own personal callbacks and every team one, open; never somebody else's personal one. `all`: every open callback of the
 * tenant, due first. `done`: the ones closed in the last `DONE_DAYS` days, with `dueCount` still the open ones'.
 */
export async function listCallbacks(tenantId: string, viewer: { userId: string; scope: "mine" | "all"; done?: boolean }): Promise<{ callbacks: CallbackRow[]; dueCount: number }> {
  const rows = await db.execute<{ id: string; state: CallbackRow["state"]; due_at: Date; zone: string; zone_source: CallbackRow["zoneSource"]; owner_kind: string;
    owner_user_id: string | null; owner_name: string | null; e164: string; number_label: string | null; client_label: string; purpose: CallbackRow["purpose"];
    requested: boolean; note: string | null; created_by: string; creator_name: string; created_at: Date; taken_by: string | null; taker_name: string | null;
    interaction_id: string; attempts: number; closed_at: Date | null; closed_by: string | null; closer_name: string | null; close_reason: CallbackRow["closeReason"];
    client_id: string; saved: SavedContact }>(sql`
    SELECT k.id, k.state, k.due_at, k.zone, k.zone_source, k.owner_kind, k.owner_user_id, o.name AS owner_name, k.e164, n.label AS number_label,
      c.name AS client_label, k.purpose, k.requested, k.note, k.created_by, cu.name AS creator_name, k.created_at, k.taken_by, t.name AS taker_name,
      k.interaction_id, k.attempts, k.closed_at, k.closed_by, x.name AS closer_name, k.close_reason,
      k.client_id, ${savedContactSql(sql`k.client_id`, sql`k.e164`)} AS saved
    FROM callbacks k
    JOIN clients c ON c.id = k.client_id
    JOIN users cu ON cu.id = k.created_by
    LEFT JOIN users o ON o.id = k.owner_user_id
    LEFT JOIN users t ON t.id = k.taken_by
    LEFT JOIN numbers n ON n.id = k.number_id
    LEFT JOIN users x ON x.id = k.closed_by
    WHERE k.tenant_id = ${tenantId}
      AND ${viewer.done ? sql`k.state = 'closed' AND k.closed_at > clock_timestamp() - make_interval(days => ${DONE_DAYS})` : sql`k.state <> 'closed'`}
      AND ${viewer.scope === "all" ? sql`TRUE` : sql`(k.owner_kind = 'team' OR k.owner_user_id = ${viewer.userId} OR k.closed_by = ${viewer.userId})`}
    ${viewer.done ? sql`ORDER BY k.closed_at DESC, k.id LIMIT 500`
      : sql`ORDER BY CASE k.state WHEN 'due' THEN 0 WHEN 'dialled' THEN 1 ELSE 2 END, k.due_at, k.id`}`);
  const callbacks = rows.map((r): CallbackRow => ({
    id: r.id, state: r.state, dueAt: new Date(r.due_at).toISOString(), zone: r.zone, zoneSource: r.zone_source,
    owner: r.owner_kind === "user" && r.owner_user_id ? { kind: "user", userId: r.owner_user_id, name: r.owner_name ?? "" } : { kind: "team" },
    mine: r.owner_kind === "user" && r.owner_user_id === viewer.userId,
    callerNumber: displayCallerNumber(r.e164), e164: r.e164, numberLabel: r.number_label, clientLabel: r.client_label, purpose: r.purpose,
    clientId: r.client_id, savedContact: r.saved ?? null,
    requested: r.requested, note: r.note, createdBy: { userId: r.created_by, name: r.creator_name }, createdAt: new Date(r.created_at).toISOString(),
    takenBy: r.taken_by ? { userId: r.taken_by, name: r.taker_name ?? "" } : null, interactionId: r.interaction_id, attempts: Number(r.attempts),
    ...(r.state === "closed" ? { closedAt: r.closed_at ? new Date(r.closed_at).toISOString() : null,
      closedBy: r.closed_by ? { userId: r.closed_by, name: r.closer_name ?? "" } : null, closeReason: r.close_reason } : {}),
  }));
  if (viewer.done) return { callbacks, dueCount: (await listCallbacks(tenantId, { ...viewer, done: false })).dueCount };
  return { callbacks, dueCount: callbacks.filter(c => c.state === "due" && (c.mine || c.owner.kind === "team")).length };
}
