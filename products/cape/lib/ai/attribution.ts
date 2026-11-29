import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";

/**
 * Whose AI spend a call's transcription and summary are, as the Cape user id the Codefox Admin gateway attributes them
 * to (`externalUserId`: Admin resolves it through `app_identities` — the link a Codefox sign-in reports — to that
 * person's org, so its per-org usage counts the call instead of filing it `unresolved`):
 *
 *  1. the call's owner once two agents have been on it (0041 `owner_user_id`);
 *  2. otherwise the first agent who took it;
 *  3. a call no agent took (a voicemail, a missed call): the admin who last saved the tenant's AI policy — the person
 *     who decided the tenant's calls go to AI and set what they may spend.
 *
 * Null only when none of them exists. A user Admin cannot resolve (one who never signed in through Codefox) leaves the
 * row `unresolved`, as before — attribution never stops a call going to AI. Nothing but this id leaves for Admin.
 */
export async function aiAttributionUser(q: DbOrTx, tenantId: string, interactionId: string): Promise<string | null> {
  const [row] = await q.execute<{ user_id: string | null }>(sql`SELECT COALESCE(
    (SELECT owner_user_id FROM interactions WHERE id = ${interactionId}),
    (SELECT s.user_id FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id
      WHERE l.interaction_id = ${interactionId} AND l.role = 'agent' ORDER BY l.started_at LIMIT 1),
    (SELECT updated_by FROM ai_policies WHERE tenant_id = ${tenantId})) AS user_id`);
  return row?.user_id ?? null;
}
