import type { DbOrTx } from "@/lib/db/client";
import { auditEvents } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
export type Actor = { type: "user" | "apiKey" | "mcp" | "respondent" | "system"; id?: string };
export async function writeAudit(tx: DbOrTx, e: { actor: Actor; action: string; targetType?: string; targetId?: string; meta?: Record<string, string | number | boolean | null> }): Promise<void> {
  await tx.insert(auditEvents).values({ id: newId("aud"), actorType: e.actor.type, actorId: e.actor.id, action: e.action, targetType: e.targetType, targetId: e.targetId, meta: e.meta ?? {} });
}
