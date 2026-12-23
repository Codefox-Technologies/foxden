import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { one, rows, type Tx } from "@/lib/db/tx";
import { DomainError } from "../errors";
import type { Id } from "../types";
import { loadAccessScope } from "@/lib/access/boards";
import { BOARD_LIST_FAMILIES, BOARD_PART_FAMILIES, checkPreference, parsePreferenceKey, type NotificationPrefsT } from "./keys";

/**
 * Only a person keeps preferences (a member or a guest, in the app or over their own key); never an agent,
 * an automation or System, and never one person's for another.
 */
function requirePerson(actor: Actor): void {
  const k = actor.principal.kind;
  if (k !== "member" && k !== "guest") throw new DomainError("forbidden", "Only a person keeps preferences.");
}

/** The actor's values for these keys (absent: never set). */
export async function readPreferences(tx: Tx, actor: Actor, keys: readonly string[]): Promise<Record<string, unknown>> {
  if (!keys.length) return {};
  const r = await rows<{ key: string; value: unknown }>(tx, sql`
    SELECT key, value FROM principal_preference
    WHERE principal_id = ${actor.principal.id} AND key = ANY(ARRAY[${sql.join(keys.map((k) => sql`${k}`), sql`, `)}]::text[])`);
  return Object.fromEntries(r.map((x) => [x.key, x.value]));
}

export async function listPreferences(tx: Tx, actor: Actor): Promise<Record<string, unknown>> {
  const r = await rows<{ key: string; value: unknown }>(tx, sql`
    SELECT key, value FROM principal_preference WHERE principal_id = ${actor.principal.id} ORDER BY key`);
  return Object.fromEntries(r.map((x) => [x.key, x.value]));
}

/** The actor's own; null forgets one. Run inside withCommandTx. */
export async function setPreference(tx: Tx, actor: Actor, key: string, value: unknown): Promise<void> {
  requirePerson(actor);
  if (actor.scope === "read") throw new DomainError("forbidden", "This key can only read.");
  if (value === null) {
    await tx.execute(sql`DELETE FROM principal_preference WHERE principal_id = ${actor.principal.id} AND key = ${key}`);
    return;
  }
  const c = checkPreference(key, value);
  if (!c.ok) throw new DomainError("validation", c.message);
  let kept = c.value;
  // A board list keeps only boards its owner can read, and a preference for one they can't is answered like
  // one that doesn't exist.
  const k = parsePreferenceKey(key)!;
  if (BOARD_LIST_FAMILIES.includes(k.family) || BOARD_PART_FAMILIES.includes(k.family)) {
    const scope = await loadAccessScope(tx, actor);
    const readable = new Set([...scope.boards.values()].filter((b) => scope.grants.has(b.id) && !b.archivedAt).map((b) => b.key));
    if (BOARD_LIST_FAMILIES.includes(k.family)) kept = (kept as string[]).filter((b, i, all) => readable.has(b) && all.indexOf(b) === i);
    else if (!readable.has(k.parts[0]!)) throw new DomainError("not_found", "There's no such board.");
  }
  const json = JSON.stringify(kept);
  if (json.length > 16_384) throw new DomainError("validation", "That preference is too big to keep.");
  await tx.execute(sql`
    INSERT INTO principal_preference (principal_id, workspace_id, key, value) VALUES (${actor.principal.id}, ${actor.principal.workspaceId}, ${key}, ${json}::jsonb)
    ON CONFLICT (principal_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`);
}

/** No actor: the notifying jobs run as System. */
export async function notificationPrefsOf(tx: Tx, principalId: Id): Promise<NotificationPrefsT | null> {
  const r = await one<{ value: NotificationPrefsT }>(tx, sql`SELECT value FROM principal_preference WHERE principal_id = ${principalId} AND key = 'notifications'`);
  return r?.value ?? null;
}

export async function notificationPrefsFor(tx: Tx, principalIds: readonly Id[]): Promise<Map<Id, NotificationPrefsT>> {
  if (!principalIds.length) return new Map();
  const r = await rows<{ principal_id: Id; value: NotificationPrefsT }>(tx, sql`
    SELECT principal_id, value FROM principal_preference
    WHERE key = 'notifications' AND principal_id = ANY(ARRAY[${sql.join(principalIds.map((p) => sql`${p}`), sql`, `)}]::uuid[])`);
  return new Map(r.map((x) => [x.principal_id, x.value]));
}
