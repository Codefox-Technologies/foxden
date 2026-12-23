import { sql, type SQL } from "drizzle-orm";
import type { AccessScope } from "@/lib/access/boards";
import { recordReadPredicate } from "@/lib/access/predicate";
import { ident } from "../ddl/manager";
import { rolesOf } from "../roles";
import type { FieldDef, Id, ObjectTypeDef } from "../types";

/**
 * Board names are only shown with a board grant. Record access is checked separately, so participant and
 * approval grants keep working.
 */
export function boardsByType(scope: AccessScope, ids: readonly Id[]): Map<Id, Id[]> {
  const groups = new Map<Id, Id[]>();
  for (const id of ids) {
    const b = scope.boards.get(id);
    if (!b || b.archivedAt) continue;
    const group = groups.get(b.objectTypeId) ?? [];
    group.push(id);
    groups.set(b.objectTypeId, group);
  }
  return groups;
}

/** Access is applied inside each table before any ordering, counts or limits. */
export function selectedTargets(scope: AccessScope, field: FieldDef, lookup: (id: Id) => ObjectTypeDef | undefined): SQL {
  const parts: SQL[] = [];
  for (const [typeId, boards] of boardsByType(scope, field.options.targetBoardIds!)) {
    const defs = lookup(typeId);
    if (!defs) continue;
    const status = rolesOf(defs).status;
    const stage = status && !scope.rules.hidden.has(status.id) ? sql`src.${ident(status.columnName!)}` : sql`NULL::uuid`;
    parts.push(sql`SELECT src.id, src.title, src.number, src.board_id, ${stage} AS stage
      FROM ${ident(defs.tableName)} src
      WHERE src.board_id = ANY(ARRAY[${sql.join(boards.map((id) => sql`${id}`), sql`, `)}]::uuid[])
        AND src.archived_at IS NULL AND ${recordReadPredicate(scope, defs, "src")}`);
  }
  return parts.length ? sql.join(parts, sql` UNION ALL `)
    : sql`SELECT NULL::uuid AS id, NULL::text AS title, NULL::bigint AS number, NULL::uuid AS board_id, NULL::uuid AS stage WHERE false`;
}
