import type { CapeFollowUp } from "@codefox/shared/contracts/contact-lookup.ts";
import { sql } from "drizzle-orm";
import { env, type Env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { fennecPeer } from "./settings";

/**
 * Where Fennec's missed calls stand in Follow-ups: a missed call makes one to-do, here, and Fennec shows
 * on the person and the deal that Cape has it waiting and who took it (`call.follow_ups`). Only the calls of a
 * client whose Fennec link is on are answered, the rule every call leaves Cape by; a call with no item (it was
 * answered, or it is not this Cape's) is absent. The taker's name is all that is said of a person.
 */
export async function followUpsForFennec(callIds: string[], e: Env = env()): Promise<CapeFollowUp[]> {
  if (!fennecPeer(e) || !callIds.length) return [];
  const ids = [...new Set(callIds)];
  const rows = await db.execute<{ interaction_id: string; state: CapeFollowUp["state"]; taker: string | null }>(sql`
    SELECT w.interaction_id, w.state, coalesce(d.name, u.name) AS taker
    FROM worklist_items w
    JOIN fennec_links l ON l.client_id = w.client_id AND l.enabled
    LEFT JOIN users u ON u.id = w.claimed_by
    LEFT JOIN users d ON d.id = w.done_by
    WHERE w.interaction_id IN (${sql.join(ids.map(id => sql`${id}`), sql`, `)})`);
  return rows.map(r => ({ callId: r.interaction_id, state: r.state, takenBy: r.taker?.trim().slice(0, 200) || null }));
}
