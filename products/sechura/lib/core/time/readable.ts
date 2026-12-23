import { sql } from "drizzle-orm";
import type { AccessScope } from "@/lib/access/boards";
import { recordReadPredicate } from "@/lib/access/predicate";
import { rows, type Tx } from "@/lib/db/tx";
import { ident } from "../ddl/manager";
import { loadTypeDefs } from "../defs";
import type { Id } from "../types";

export const uuidArray = (ids: Id[]) => sql`ARRAY[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::uuid[]`;

export interface RecordRef { id: Id; displayId: string; title: string }

/**
 * The same decision every list uses. Every list and total of time entries and bookings passes its record
 * ids through here, so a record the reader can't see contributes nothing, not even a zero row.
 */
export async function readableRecordRefs(tx: Tx, scope: AccessScope, ids: Iterable<Id>): Promise<Map<Id, RecordRef>> {
  const all = [...new Set(ids)];
  const out = new Map<Id, RecordRef>();
  if (!all.length) return out;
  const byType = await rows<{ object_type_id: Id; ids: Id[] }>(tx, sql`
    SELECT object_type_id, array_agg(id) AS ids FROM record_index
    WHERE workspace_id = ${scope.actor.principal.workspaceId} AND id = ANY(${uuidArray(all)})
    GROUP BY object_type_id`);
  for (const t of byType) {
    const defs = await loadTypeDefs(tx, t.object_type_id);
    const hit = await rows<{ id: Id; number: string; title: string }>(tx, sql`
      SELECT r.id, r.number::text AS number, r.title FROM ${ident(defs.tableName)} r
      WHERE r.id = ANY(${uuidArray(t.ids)}) AND ${recordReadPredicate(scope, defs, "r")}`);
    for (const h of hit) out.set(h.id, { id: h.id, displayId: `${defs.numberPrefix}-${h.number}`, title: h.title });
  }
  return out;
}

export async function readableRecordIds(tx: Tx, scope: AccessScope, ids: Iterable<Id>): Promise<Set<Id>> {
  return new Set((await readableRecordRefs(tx, scope, ids)).keys());
}

/**
 * Depth at most 3, walked THROUGH readable records only: a readable grandchild under a hidden child is
 * left out, as parent masking would hide the link.
 */
export async function readableDescendantIds(tx: Tx, scope: AccessScope, recordId: Id): Promise<Id[]> {
  const out: Id[] = [];
  let level: Id[] = [recordId];
  for (let depth = 0; depth < 3 && level.length; depth++) {
    const kids = await rows<{ id: Id }>(tx, sql`SELECT id FROM record_index WHERE parent_id = ANY(${uuidArray(level)})`);
    const ok = await readableRecordIds(tx, scope, kids.map((k) => k.id));
    level = kids.map((k) => k.id).filter((id) => ok.has(id));
    out.push(...level);
  }
  return out;
}
