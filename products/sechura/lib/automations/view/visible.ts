import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { canReadRecord, recordAccessView } from "@/lib/access/decision";
import type { AutomationDefinitionT } from "@/lib/automations/contract";
import { loadTypeDefs, typeOfRecord } from "@/lib/core/defs";
import { notFound } from "@/lib/core/errors";
import type { Condition } from "@/lib/core/query/ast";
import { loadRecords } from "@/lib/core/records/rows";
import type { FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import { one, rows, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";

/**
 * An automation the reader can't see (it acts on no board they hold) is `not_found`, byte-identical to one
 * that doesn't exist.
 */

export async function visibleAutomationIds(tx: Tx, scope: AccessScope): Promise<Set<Id>> {
  const boards = [...scope.grants.keys()];
  if (!boards.length) return new Set();
  const r = await rows<{ automation_id: Id }>(tx, sql`
    SELECT DISTINCT g.automation_id FROM automation_grant g JOIN automation a ON a.id = g.automation_id
    WHERE g.scope AND a.workspace_id = ${scope.actor.principal.workspaceId}
      AND g.board_id = ANY(ARRAY[${sql.join(boards.map((b) => sql`${b}`), sql`, `)}]::uuid[])`);
  return new Set(r.map((x) => x.automation_id));
}

export interface AutomationRow {
  id: Id; key: string; name: string; object_type_id: Id; service_principal_id: Id; current_version: number;
  archived: boolean; off: boolean; trigger_kind: string;
}

/**
 * Its only version was still on trial when trials went: it never runs until someone saves it again.
 * Dispatch must leave it out the same way.
 */
export const NEVER_LIVE = sql`(a.shadow_version IS NOT NULL AND a.shadow_version = a.current_version)`;

/** By key or id; `not_found` unless the reader may see it. */
export async function visibleAutomation(tx: Tx, actor: Actor, keyOrId: string): Promise<AutomationRow> {
  const a = await one<AutomationRow>(tx, sql`
    SELECT id, key, name, object_type_id, service_principal_id, current_version, archived_at IS NOT NULL AS archived,
           ${NEVER_LIVE} AS off, trigger_kind
    FROM automation a WHERE workspace_id = ${actor.principal.workspaceId}
      AND ${isUuid(keyOrId) ? sql`id = ${keyOrId}::uuid` : sql`key = ${keyOrId}`}`);
  if (!a || !(await visibleAutomationIds(tx, await loadAccessScope(tx, actor))).has(a.id)) throw notFound("automation");
  return a;
}

export async function definitionOf(tx: Tx, automationId: Id, version: number): Promise<AutomationDefinitionT> {
  const v = await one<{ definition: AutomationDefinitionT }>(tx, sql`SELECT definition FROM automation_version WHERE automation_id = ${automationId} AND version = ${version}`);
  if (!v) throw notFound("version");
  return v.definition;
}

export async function scopeBoardsOf(tx: Tx, automationId: Id): Promise<Id[]> {
  return (await rows<{ board_id: Id }>(tx, sql`SELECT board_id FROM automation_grant WHERE automation_id = ${automationId} AND scope ORDER BY board_id`)).map((x) => x.board_id);
}

export async function readableIds(tx: Tx, actor: Actor, ids: Id[]): Promise<Set<Id>> {
  const scope = await loadAccessScope(tx, actor);
  const out = new Set<Id>();
  const byType = new Map<Id, Id[]>();
  for (const id of new Set(ids)) {
    const t = await typeOfRecord(tx, actor.principal.workspaceId, id);
    if (t) byType.set(t, [...(byType.get(t) ?? []), id]);
  }
  for (const [t, tIds] of byType) {
    const defs = await loadTypeDefs(tx, t);
    for (const l of await loadRecords(tx, defs, tIds)) if (canReadRecord(scope, recordAccessView(defs, l.row))) out.add(l.row.id);
  }
  return out;
}

export function conditionFields(c: Condition, defs: ObjectTypeDef, lookup: (id: Id) => ObjectTypeDef | undefined): Array<{ defs: ObjectTypeDef; field: FieldDef }> {
  const out: Array<{ defs: ObjectTypeDef; field: FieldDef }> = [];
  const walk = (x: Condition, d: ObjectTypeDef) => {
    if ("all" in x) return x.all.forEach((y) => walk(y, d));
    if ("any" in x) return x.any.forEach((y) => walk(y, d));
    if ("not" in x) return walk(x.not, d);
    if ("event" in x) {
      if (x.event === "actor_is") return;
      const f = d.fields.find((y) => y.key === x.field);
      if (f) out.push({ defs: d, field: f });
      return;
    }
    if ("linked" in x) {
      const f = d.fields.find((y) => y.key === x.linked.field);
      if (!f) return;
      out.push({ defs: d, field: f });
      const t = f.options.targetObjectTypeId ? lookup(f.options.targetObjectTypeId) : undefined;
      if (t && "where" in x.linked) walk(x.linked.where, t);
      return;
    }
    if ("field" in x.left) {
      const key = x.left.field;
      const f = d.fields.find((y) => y.key === key);
      if (f) out.push({ defs: d, field: f });
    }
  };
  walk(c, defs);
  return out;
}
