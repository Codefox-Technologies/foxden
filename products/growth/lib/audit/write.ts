import type { DbOrTx } from "@/lib/db/client";
import { auditEvents } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

/** A group of checks can have one activity entry. State changes always keep their own entries. */
export interface CheckOptions {
  batch?: boolean;
  reportTransient?: boolean;
}

export type Actor = { type: "user"; id: string } | { type: "system" };

/** A Growth user, or an Owner in Foxden Admin who has no account here. */
export type Stopper = { id: string } | null;
export const actorOf = (by: Stopper): Actor => (by ? { type: "user", id: by.id } : { type: "system" });

/**
 * One line of the activity log, in the transaction of the change it records. `meta` holds ids, counts and level
 * words: never a name, an address or a body.
 */
export async function writeAudit(
  tx: DbOrTx,
  e: { actor: Actor; action: string; targetType?: string; targetId?: string; meta?: Record<string, string | number | boolean | null> },
): Promise<void> {
  await tx.insert(auditEvents).values({
    id: newId("aud"),
    actorType: e.actor.type,
    actorId: e.actor.type === "user" ? e.actor.id : null,
    action: e.action,
    targetType: e.targetType,
    targetId: e.targetId,
    meta: e.meta ?? {},
  });
}
