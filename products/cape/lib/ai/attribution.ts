import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";

/**
 * Whose AI spend a call is, as the Cape user id the gateway attributes it to: the call's owner, else the first agent who took it,
 * else the admin who last saved the AI policy. Null only when none exists; attribution never stops a call going to AI. Nothing but
 * this id leaves for Admin.
 */
export async function aiAttributionUser(q: DbOrTx, tenantId: string, interactionId: string): Promise<string | null> {
  const [row] = await q.execute<{ user_id: string | null }>(sql`SELECT COALESCE(
    (SELECT owner_user_id FROM interactions WHERE id = ${interactionId}),
    (SELECT s.user_id FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id
      WHERE l.interaction_id = ${interactionId} AND l.role = 'agent' ORDER BY l.started_at LIMIT 1),
    (SELECT updated_by FROM ai_policies WHERE tenant_id = ${tenantId})) AS user_id`);
  return row?.user_id ?? null;
}
