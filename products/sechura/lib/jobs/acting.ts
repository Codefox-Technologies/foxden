import { sql } from "drizzle-orm";
import { loadActor, type Actor, type CredentialScope } from "@/lib/access/actor";
import type { Channel, Id } from "@/lib/core/types";
import { one, type Tx } from "@/lib/db/tx";

/**
 * Never an Actor snapshot: the worker rebuilds the Actor when the job RUNS, so a board they left, a
 * deactivation or a revoked key all count.
 */
export interface ActingAs {
  principalId: Id;
  channel: Channel;
  credentialId: Id | null;
  scope: CredentialScope;
}

export function actingAs(actor: Actor): ActingAs {
  return { principalId: actor.principal.id, channel: actor.channel, credentialId: actor.credentialId, scope: actor.scope };
}

export function actingFrom(payload: Record<string, unknown>): ActingAs {
  const a = payload.acting as Partial<ActingAs> | undefined;
  if (!a || typeof a.principalId !== "string" || typeof a.channel !== "string") throw new Error("job payload has no acting principal");
  return { principalId: a.principalId, channel: a.channel, credentialId: a.credentialId ?? null, scope: a.scope === "read" ? "read" : "readwrite" };
}

/**
 * A credential revoked since, or one that no longer belongs to them, acts as a deactivated principal, so
 * every command and read refuses.
 */
export async function actingActor(tx: Tx, a: ActingAs): Promise<Actor> {
  const actor = await loadActor(tx, a.principalId, { channel: a.channel, credentialId: a.credentialId, scope: a.scope, recentAuth: false });
  if (!a.credentialId) return actor;
  const key = await one<{ ok: boolean }>(tx, sql`
    SELECT (revoked_at IS NULL AND principal_id = ${a.principalId}) AS ok FROM api_key WHERE id = ${a.credentialId}`);
  if (key?.ok) return actor;
  return { ...actor, principal: { ...actor.principal, deactivatedAt: actor.principal.deactivatedAt ?? new Date(0) } };
}
