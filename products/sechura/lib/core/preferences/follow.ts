import { sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/tx";
import { principalCanRead } from "../card/access";
import { loadTypeDefs } from "../defs";
import { registerWriteHook, type RecordChange } from "../records/hooks";
import type { Id } from "../types";
import { followsWhen } from "./keys";
import { notificationPrefsFor } from "./store";

/**
 * Following by yourself, each person's own choice. A follow never grants access: someone put on a record
 * they can't read follows nothing. Values arriving in bulk never follow (the causes card/notify.ts skips
 * too).
 */
const BULK: ReadonlySet<string> = new Set(["import", "template", "conversion"]);

function people(v: unknown): Id[] {
  if (typeof v === "string") return [v];
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

export async function autoFollow(tx: Tx, change: RecordChange): Promise<void> {
  if (BULK.has(change.cause ?? "command") || (change.kind !== "created" && change.kind !== "updated")) return;
  const wants = new Map<Id, "created" | "assigned">();
  const me = change.actor.principal;
  if (change.kind === "created" && (me.kind === "member" || me.kind === "guest")) wants.set(me.id, "created");
  const defs = await loadTypeDefs(tx, change.record.objectTypeId);
  for (const f of defs.fields) {
    if ((f.type !== "person" && f.type !== "people") || f.archivedAt) continue;
    const had = new Set(people(change.before?.values[f.key]));
    for (const id of people(change.record.values[f.key])) if (!had.has(id) && !wants.has(id)) wants.set(id, "assigned");
  }
  if (!wants.size) return;
  const prefs = await notificationPrefsFor(tx, [...wants.keys()]);
  for (const [who, event] of wants) {
    if (!followsWhen(prefs.get(who), event)) continue;
    if (event === "assigned" && !(await principalCanRead(tx, defs, change.record, who))) continue;
    await tx.execute(sql`INSERT INTO follower (record_id, principal_id, added_by) VALUES (${change.record.id}, ${who}, ${who}) ON CONFLICT DO NOTHING`);
  }
}

export function registerAutoFollowHook(): void {
  const g = globalThis as unknown as { __workAutoFollow?: () => void };
  g.__workAutoFollow ??= registerWriteHook(autoFollow);
}
