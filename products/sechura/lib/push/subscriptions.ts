import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { DomainError, notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid, newId } from "@/lib/ids";
import { checkEndpoint, pushConfigured } from "./config";

/** Only a person has them, and only their own: every read and write here is by the actor's own id. */
export interface PushDevice { id: Id; label: string | null; createdAt: Date; lastSentAt: Date | null }
export const MAX_DEVICES = 10;

function requirePerson(actor: Actor, write: boolean): void {
  const k = actor.principal.kind;
  if (k !== "member" && k !== "guest") throw new DomainError("forbidden", "Only a person turns on push.");
  if (write && actor.scope === "read") throw new DomainError("forbidden", "This key can only read.");
}

const view = (r: Record<string, unknown>): PushDevice => ({ id: r.id as Id, label: (r.label as string | null) ?? null, createdAt: toDate(r.created_at)!, lastSentAt: toDate(r.last_sent_at) });

/** One short line of plain text. */
const cleanLabel = (v: unknown): string | null => typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80) || null : null;

/**
 * Saved again, it is renewed. A browser someone else had turned push on in is theirs no more: whoever is
 * signed in is who its pushes are for.
 */
export async function addPushDevice(tx: Tx, actor: Actor, input: { endpoint: unknown; label?: unknown }): Promise<PushDevice> {
  requirePerson(actor, true);
  if (!pushConfigured()) throw new DomainError("validation", "Push isn't set up on this server.");
  const url = checkEndpoint(input.endpoint).toString();
  const me = actor.principal.id;
  await tx.execute(sql`SELECT id FROM principal WHERE id = ${me} FOR UPDATE`);
  const [c] = await rows<{ n: number; mine: boolean }>(tx, sql`
    SELECT count(*)::int AS n, bool_or(endpoint = ${url}) AS mine FROM push_subscription WHERE principal_id = ${me}`);
  if ((c?.n ?? 0) >= MAX_DEVICES && !c?.mine) throw new DomainError("validation", `Push is on for ${MAX_DEVICES} devices already. Turn it off on one first.`);
  const r = await one<Record<string, unknown>>(tx, sql`
    INSERT INTO push_subscription (id, workspace_id, principal_id, endpoint, label)
    VALUES (${newId()}, ${actor.principal.workspaceId}, ${me}, ${url}, ${cleanLabel(input.label)})
    ON CONFLICT (endpoint) DO UPDATE SET principal_id = EXCLUDED.principal_id, workspace_id = EXCLUDED.workspace_id,
      label = EXCLUDED.label, failures = 0,
      last_sent_at = CASE WHEN push_subscription.principal_id = EXCLUDED.principal_id THEN push_subscription.last_sent_at END,
      checked_at = CASE WHEN push_subscription.principal_id = EXCLUDED.principal_id THEN push_subscription.checked_at END,
      created_at = CASE WHEN push_subscription.principal_id = EXCLUDED.principal_id THEN push_subscription.created_at ELSE now() END
    RETURNING id, label, created_at, last_sent_at`);
  return view(r!);
}

/** By id or push address. Someone else's: not found. */
export async function removePushDevice(tx: Tx, actor: Actor, input: { id?: unknown; endpoint?: unknown }): Promise<void> {
  requirePerson(actor, true);
  const me = actor.principal.id;
  const which = isUuid(input.id) ? sql`id = ${input.id}` : typeof input.endpoint === "string" ? sql`endpoint = ${input.endpoint}` : null;
  if (!which) throw notFound("device");
  const r = await rows(tx, sql`DELETE FROM push_subscription WHERE principal_id = ${me} AND ${which} RETURNING id`);
  if (!r.length && isUuid(input.id)) throw notFound("device");
}
