import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { displayCallerNumber } from "@/lib/calls/display";
import type { CallbackRow } from "@/lib/outbound/callbacks";

/**
 * The callbacks read model (plan 03 P5), in the contract the console and the Team page code against. Read-only:
 * booking, dialling, finishing and reassigning are engine decisions (`lib/engine/callbacks.ts`).
 *
 *  - `mine`: what one agent is offered — her own personal callbacks and every team one, open (pending, due, or being
 *    called). A personal callback of somebody else is never in it.
 *  - `all`: every open callback of the tenant, for a lead's reassign.
 *
 * Due first (oldest due at the top), then the ones being called, then the later ones by time. Outstanding work is
 * returned whole, like the worklist.
 */
export async function listCallbacks(tenantId: string, viewer: { userId: string; scope: "mine" | "all" }): Promise<{ callbacks: CallbackRow[]; dueCount: number }> {
  const rows = await db.execute<{ id: string; state: CallbackRow["state"]; due_at: Date; zone: string; zone_source: CallbackRow["zoneSource"]; owner_kind: string;
    owner_user_id: string | null; owner_name: string | null; e164: string; number_label: string | null; client_label: string; purpose: CallbackRow["purpose"];
    requested: boolean; note: string | null; created_by: string; creator_name: string; created_at: Date; taken_by: string | null; taker_name: string | null;
    interaction_id: string; attempts: number }>(sql`
    SELECT k.id, k.state, k.due_at, k.zone, k.zone_source, k.owner_kind, k.owner_user_id, o.name AS owner_name, k.e164, n.label AS number_label,
      c.name AS client_label, k.purpose, k.requested, k.note, k.created_by, cu.name AS creator_name, k.created_at, k.taken_by, t.name AS taker_name,
      k.interaction_id, k.attempts
    FROM callbacks k
    JOIN clients c ON c.id = k.client_id
    JOIN users cu ON cu.id = k.created_by
    LEFT JOIN users o ON o.id = k.owner_user_id
    LEFT JOIN users t ON t.id = k.taken_by
    LEFT JOIN numbers n ON n.id = k.number_id
    WHERE k.tenant_id = ${tenantId} AND k.state <> 'closed'
      AND ${viewer.scope === "all" ? sql`TRUE` : sql`(k.owner_kind = 'team' OR k.owner_user_id = ${viewer.userId})`}
    ORDER BY CASE k.state WHEN 'due' THEN 0 WHEN 'dialled' THEN 1 ELSE 2 END, k.due_at, k.id`);
  const callbacks = rows.map((r): CallbackRow => ({
    id: r.id, state: r.state, dueAt: new Date(r.due_at).toISOString(), zone: r.zone, zoneSource: r.zone_source,
    owner: r.owner_kind === "user" && r.owner_user_id ? { kind: "user", userId: r.owner_user_id, name: r.owner_name ?? "" } : { kind: "team" },
    mine: r.owner_kind === "user" && r.owner_user_id === viewer.userId,
    callerNumber: displayCallerNumber(r.e164), e164: r.e164, numberLabel: r.number_label, clientLabel: r.client_label, purpose: r.purpose,
    requested: r.requested, note: r.note, createdBy: { userId: r.created_by, name: r.creator_name }, createdAt: new Date(r.created_at).toISOString(),
    takenBy: r.taken_by ? { userId: r.taken_by, name: r.taker_name ?? "" } : null, interactionId: r.interaction_id, attempts: Number(r.attempts),
  }));
  return { callbacks, dueCount: callbacks.filter(c => c.state === "due" && (c.mine || c.owner.kind === "team")).length };
}
