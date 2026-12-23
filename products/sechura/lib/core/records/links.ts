import { sql } from "drizzle-orm";
import type { AccessScope } from "@/lib/access/boards";
import { recordReadPredicate } from "@/lib/access/predicate";
import { rows, type Tx } from "@/lib/db/tx";
import { ident } from "../ddl/manager";
import { loadTypeDefs } from "../defs";
import { fieldType } from "../fields/registry";
import { boardsByType, selectedTargets } from "./link-targets";
import { rolesOf } from "../roles";
import type { FieldDef, Id, ObjectTypeDef } from "../types";

/**
 * The batched form of `getRecord`'s links, ONE query per field for the whole page. The target's access
 * predicate is ANDed in, so a hidden record is absent from the chips, from `total` and from the order.
 * Forward fields in the field's order, backlinks oldest first. A link field hidden from the reader has no
 * cell at all, and a chip has no colour when the target's status field is hidden from them.
 */
export interface LinkChip { boardName?: string; id: Id; displayId: string; title: string; colour: string | null }
export interface LinkCell { items: LinkChip[]; total: number }

/** Chips per cell by default. */
export const LINK_CELL_LIMIT = 5;
/** The most a full list (the picker's) reads for one record's field. */
export const LINK_LIST_MAX = 500;

export const linkFieldsOf = (defs: ObjectTypeDef, keys?: readonly string[]): FieldDef[] =>
  defs.fields.filter((f) => !f.archivedAt && fieldType(f.type).storage === "link" && (!!f.options.targetObjectTypeId || !!f.options.targetBoardIds) && (!keys || keys.includes(f.key)));

const firstStatus = (defs: ObjectTypeDef): FieldDef | undefined => rolesOf(defs).status ?? undefined;

/**
 * The caller has already decided the reader may read `recordIds` themselves. Keyed record id, then field
 * key.
 */
export async function readableLinkCells(
  tx: Tx, scope: AccessScope, defs: ObjectTypeDef, recordIds: readonly Id[], fieldKeys?: readonly string[], opts: { limit?: number } = {},
): Promise<Map<Id, Record<string, LinkCell>>> {
  const out = new Map<Id, Record<string, LinkCell>>();
  const ids = [...new Set(recordIds)];
  const fields = linkFieldsOf(defs, fieldKeys).filter((f) => !scope.rules.hidden.has(f.id));
  if (!ids.length || !fields.length) return out;
  for (const id of ids) out.set(id, Object.fromEntries(fields.map((f) => [f.key, { items: [], total: 0 }])));
  const limit = Math.max(1, Math.min(opts.limit ?? LINK_CELL_LIMIT, LINK_LIST_MAX));
  const idList = sql`ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[]`;
  for (const f of fields) {
    const targets = new Map<Id, ObjectTypeDef>();
    const types = f.options.targetBoardIds ? boardsByType(scope, f.options.targetBoardIds).keys() : [f.options.targetObjectTypeId!];
    for (const id of types) targets.set(id, await loadTypeDefs(tx, id));
    if (!targets.size) continue;
    const single = f.options.targetObjectTypeId ? targets.get(f.options.targetObjectTypeId) : undefined;
    const relation = single ? ident(single.tableName) : sql`(${selectedTargets(scope, f, (id) => targets.get(id))})`;
    const readable = single ? sql`t.archived_at IS NULL AND ${recordReadPredicate(scope, single, "t")}` : sql`true`;
    const inverse = f.options.inverseOf;
    const mine = inverse ? sql`l.to_record` : sql`l.from_record`;
    const theirs = inverse ? sql`l.from_record` : sql`l.to_record`;
    const order = inverse ? sql`l.created_at, l.id` : sql`l.position, l.id`;
    const status = single && firstStatus(single);
    const stage = !single ? sql`t.stage` : status && !scope.rules.hidden.has(status.id) ? sql`t.${ident(status.columnName!)}` : sql`NULL::uuid`;
    const got = await rows<{ rec: Id; id: Id; board_id: Id; number: string; title: string; stage: Id | null; total: string }>(tx, sql`
      SELECT x.rec, x.id, x.board_id, x.number, x.title, x.stage, x.total FROM (
        SELECT ${mine} AS rec, t.id, t.board_id, t.number::text AS number, t.title,
               ${stage} AS stage,
               row_number() OVER (PARTITION BY ${mine} ORDER BY ${order}) AS rn,
               count(*) OVER (PARTITION BY ${mine})::text AS total
        FROM record_link l JOIN ${relation} t ON t.id = ${theirs}
        WHERE l.field_id = ${inverse ?? f.id}::uuid AND ${mine} = ANY(${idList})
          AND ${readable}
      ) x WHERE x.rn <= ${limit} ORDER BY x.rec, x.rn`);
    const colours = new Map<Id, string>();
    for (const target of targets.values()) {
      const field = firstStatus(target);
      if (field && !scope.rules.hidden.has(field.id))
        for (const s of target.stages.get(field.id) ?? []) colours.set(s.id, s.colour);
    }
    for (const g of got) {
      const cell = out.get(g.rec)![f.key]!;
      cell.total = Number(g.total);
      const board = scope.boards.get(g.board_id);
      const target = single ?? targets.get(board!.objectTypeId)!;
      const boardName = !single && board && scope.grants.has(g.board_id) ? board.name : undefined;
      cell.items.push({ ...(boardName ? { boardName } : {}), id: g.id, displayId: `${target.numberPrefix}-${g.number}`, title: g.title, colour: g.stage ? colours.get(g.stage) ?? null : null });
    }
  }
  return out;
}
