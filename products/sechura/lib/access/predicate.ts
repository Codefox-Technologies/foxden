import { sql, type SQL } from "drizzle-orm";
import { ident } from "@/lib/core/ddl/manager";
import type { Id, ObjectTypeDef } from "@/lib/core/types";
import type { AccessScope } from "./boards";
import { mayParticipate, participantFields, privateBoardIds } from "./decision";
import { portalReadPredicate } from "./portal";
import { rulesFor, rulesSql } from "./rules/decide";

/**
 * ANDed where work is gathered from every board (Home, search, the SLA queue, work by person): an archived
 * board's records are read by opening one, never listed.
 */
export function onLiveBoard(scope: AccessScope, alias: string): SQL {
  const archived = [...scope.boards.values()].filter((b) => b.archivedAt).map((b) => b.id);
  return archived.length ? sql`${sql.identifier(alias)}.board_id <> ALL(ARRAY[${sql.join(archived.map((b) => sql`${b}`), sql`, `)}]::uuid[])` : sql`true`;
}

/**
 * The SQL form of `canReadRecord` over `<alias>`, ANDed into every list query, linked condition and
 * search.
 * Its own subquery aliases start `acc_`, so it nests inside other queries.
 */
export function recordReadPredicate(scope: AccessScope, defs: ObjectTypeDef, alias: string): SQL {
  if (scope.actor.principal.kind === "client") return portalReadPredicate(scope, alias);
  const a = sql.identifier(alias);
  // A public link's reader: exactly the shared view's live records (its board,
  // its saved filter, never archived). Anything else, including any other type, is false.
  if (scope.actor.principal.kind === "public") {
    const pv = scope.public;
    if (!pv || pv.objectTypeId !== defs.id) return sql`false`;
    return sql`(${a}.board_id = ${pv.boardId}::uuid AND ${a}.archived_at IS NULL AND ${pv.filter(alias)})`;
  }
  const parts: SQL[] = [];
  const ids = (list: Id[]) => sql`ARRAY[${sql.join(list.map((b) => sql`${b}`), sql`, `)}]::uuid[]`;
  // Boards under the same rules share one disjunct, and only this type's boards are named: every board for
  // every type outgrew a query's parameters at a few hundred of each.
  let boardIds = [...scope.grants.keys()].filter((b) => scope.boards.get(b)?.objectTypeId === defs.id);
  if (scope.rules.record.length) {
    const restricted = new Map<string, { boards: Id[]; rules: ReturnType<typeof rulesFor> }>();
    boardIds = boardIds.filter((b) => {
      const rules = rulesFor(scope, defs.id, b, "read");
      if (!rules.length) return true;
      const sig = rules.map((r) => r.id).join(",");
      const g = restricted.get(sig) ?? { boards: [], rules };
      g.boards.push(b);
      restricted.set(sig, g);
      return false;
    });
    for (const g of restricted.values()) parts.push(sql`(${a}.board_id = ANY(${ids(g.boards)}) AND ${rulesSql(scope, defs, g.rules, alias)})`);
  }
  if (boardIds.length) parts.unshift(sql`${a}.board_id = ANY(${ids(boardIds)})`);
  if (mayParticipate(scope)) {
    const me = scope.actor.principal.id;
    const priv = privateBoardIds(scope);
    const notPrivate = priv.length ? sql` AND ${a}.board_id <> ALL(ARRAY[${sql.join(priv.map((b) => sql`${b}`), sql`, `)}]::uuid[])` : sql``;
    // An agent's participant grant stops at a private board, as in canReadRecord.
    const fieldsGrant = scope.actor.principal.kind === "agent" ? notPrivate : sql``;
    for (const f of participantFields(defs)) {
      if (f.type === "person" && f.columnName) parts.push(sql`(${a}.${ident(f.columnName)} = ${me}::uuid${fieldsGrant})`);
      // `id IN (the records naming me)`, not a correlated EXISTS: under this OR Postgres costs an EXISTS as an
      // index probe per row, which tripled every list's estimate at 100k records and led to nested loops and
      // JIT.
      if (f.type === "people")
        parts.push(sql`(${a}.id IN (SELECT acc_m.record_id FROM record_multi acc_m WHERE acc_m.field_id = ${f.id}::uuid AND acc_m.value = ${me}::uuid)${fieldsGrant})`);
    }
    // The same set the yes/no form reads.
    const approvals = [...scope.approvalRecords].filter(([, t]) => t === defs.id).map(([r]) => r);
    if (approvals.length) {
      // Never on a private board, as in canReadRecord.
      parts.push(sql`(${a}.id = ANY(ARRAY[${sql.join(approvals.map((r) => sql`${r}`), sql`, `)}]::uuid[])${notPrivate})`);
    }
  }
  if (!parts.length) return sql`false`;
  return sql`(${sql.join(parts, sql` OR `)})`;
}
