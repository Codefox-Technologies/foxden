import { sql } from "drizzle-orm";
import type { AccessScope } from "@/lib/access/boards";
import { readableBoardByKey } from "@/lib/access/boards";
import { canReadRecord, recordAccessView } from "@/lib/access/decision";
import { ident } from "@/lib/core/ddl/manager";
import { loadTypeDefs } from "@/lib/core/defs";
import { DomainError, notFound } from "@/lib/core/errors";
import { loadRecords } from "@/lib/core/records/rows";
import type { BoardRow, Id, ObjectTypeDef } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";

/** Anything the caller can't read resolves to `not_found`, exactly like something that doesn't exist. */

const DISPLAY_ID = /^([A-Za-z][A-Za-z0-9]{0,7})-(\d{1,15})$/;

/**
 * A uuid is returned as-is: the read or command that follows decides readability. Prefixes needn't be
 * unique across types, so two readable records can share a display id: refused, never a guess. One the
 * caller can't read doesn't count, so the refusal reveals nothing.
 */
export async function resolveRecordRef(tx: Tx, scope: AccessScope, ref: string): Promise<Id> {
  const s = ref.trim();
  if (isUuid(s.toLowerCase())) return s.toLowerCase();
  const m = DISPLAY_ID.exec(s);
  if (!m) throw notFound();
  const types = await rows<{ id: Id; table_name: string }>(tx, sql`
    SELECT id, table_name FROM object_type
    WHERE workspace_id = ${scope.actor.principal.workspaceId} AND number_prefix = ${m[1]!.toUpperCase()}
    ORDER BY created_at, id`);
  const readable: Id[] = [];
  for (const t of types) {
    const hit = await rows<{ id: Id }>(tx, sql`SELECT id FROM ${ident(t.table_name)} WHERE number = ${m[2]!}::bigint`);
    if (!hit[0]) continue;
    const defs = await loadTypeDefs(tx, t.id);
    const [rec] = await loadRecords(tx, defs, [hit[0].id]);
    if (rec && canReadRecord(scope, recordAccessView(defs, rec.row))) readable.push(rec.row.id);
  }
  if (readable.length > 1) {
    throw new DomainError("validation", `${s} names more than one record you can see (${readable.length} types share the prefix ${m[1]!.toUpperCase()}). Use the record's id instead.`, { ids: readable });
  }
  if (readable[0]) return readable[0];
  throw notFound();
}

export function boardByKey(scope: AccessScope, key: string): BoardRow {
  const b = readableBoardByKey(scope, key);
  if (!b) throw notFound("board");
  return b;
}

/** Those with at least one readable board. */
export function visibleTypeIds(scope: AccessScope): Set<Id> {
  const out = new Set<Id>();
  for (const id of scope.grants.keys()) out.add(scope.boards.get(id)!.objectTypeId);
  return out;
}

/** Only if the caller has a readable board of it. */
export async function typeByKey(tx: Tx, scope: AccessScope, key: string): Promise<ObjectTypeDef> {
  const r = await rows<{ id: Id }>(tx, sql`
    SELECT id FROM object_type WHERE workspace_id = ${scope.actor.principal.workspaceId} AND key = ${key}`);
  if (!r[0] || !visibleTypeIds(scope).has(r[0].id)) throw notFound("object type");
  return loadTypeDefs(tx, r[0].id);
}

export async function readableIds(tx: Tx, scope: AccessScope, ids: Id[]): Promise<Set<Id>> {
  const out = new Set<Id>();
  const uniq = [...new Set(ids)];
  if (!uniq.length) return out;
  const idx = await rows<{ id: Id; object_type_id: Id }>(tx, sql`
    SELECT id, object_type_id FROM record_index
    WHERE workspace_id = ${scope.actor.principal.workspaceId}
      AND id = ANY(ARRAY[${sql.join(uniq.map((i) => sql`${i}`), sql`, `)}]::uuid[])`);
  const byType = new Map<Id, Id[]>();
  for (const r of idx) byType.set(r.object_type_id, [...(byType.get(r.object_type_id) ?? []), r.id]);
  for (const [typeId, list] of byType) {
    const defs = await loadTypeDefs(tx, typeId);
    for (const l of await loadRecords(tx, defs, list))
      if (canReadRecord(scope, recordAccessView(defs, l.row))) out.add(l.row.id);
  }
  return out;
}
