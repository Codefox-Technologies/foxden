import { sql, type SQL } from "drizzle-orm";
import type { AccessScope } from "@/lib/access/boards";
import { participantReach } from "@/lib/access/decision";
import { recordReadPredicate } from "@/lib/access/predicate";
import type { Tx } from "@/lib/db/tx";
import { ident } from "../ddl/manager";
import { loadWorkspaceTypeDefs } from "../defs";
import type { ObjectTypeDef } from "../types";

/** By a granted board, or a participant path. */
export async function reachableTypes(tx: Tx, scope: AccessScope): Promise<ObjectTypeDef[]> {
  const out: ObjectTypeDef[] = [];
  const granted = new Set([...scope.grants.keys()].map((b) => scope.boards.get(b)?.objectTypeId));
  for (const d of await loadWorkspaceTypeDefs(tx, scope.actor.principal.workspaceId))
    if (granted.has(d.id) || participantReach(scope, d)) out.push(d);
  return out;
}

/**
 * True when the record whose id is `recordId` is readable by the scope's actor right now: one index probe
 * per reachable type, each ANDing recordReadPredicate. For surfaces that hold record ids rather than
 * scanning a type table.
 */
export function readableRecordSql(scope: AccessScope, types: ObjectTypeDef[], recordId: SQL): SQL {
  if (!types.length) return sql`false`;
  return sql`(${sql.join(types.map((d) => sql`EXISTS (SELECT 1 FROM ${ident(d.tableName)} rr WHERE rr.id = ${recordId} AND ${recordReadPredicate(scope, d, "rr")})`), sql` OR `)})`;
}
