import type { Actor } from "@/lib/access/actor";
import { grantOn, loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { visibleDefs } from "@/lib/access/decision";
import { loadTypeDefs } from "@/lib/core/defs";
import { fieldType } from "@/lib/core/fields/registry";
import { getRecord } from "@/lib/core/records/read";
import { groupCounts, listableBoardIds, listRecords, MAX_LIMIT } from "@/lib/core/query/list";
import type { Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { rows as dbRows, type Tx } from "@/lib/db/tx";
import { sql } from "drizzle-orm";

/**
 * Counted and listed only through groupCounts / listRecords over `listableBoardIds`, so a sub-item the
 * viewer can't read is neither counted nor shown.
 */

/** Among the boards in scope. */
async function childTypes(tx: Tx, scope: AccessScope, defs: ObjectTypeDef): Promise<ObjectTypeDef[]> {
  const seen = new Map<Id, ObjectTypeDef>();
  for (const b of scope.boards.values()) {
    if (b.archivedAt || seen.has(b.objectTypeId)) continue;
    seen.set(b.objectTypeId, b.objectTypeId === defs.id ? defs : await loadTypeDefs(tx, b.objectTypeId));
  }
  return [...seen.values()].filter((t) => !t.archivedAt && t.allowedParentTypeIds.includes(defs.id));
}

/** Absent = none. */
export async function childCounts(tx: Tx, actor: Actor, defs: ObjectTypeDef, parentIds: readonly Id[]): Promise<Record<Id, number>> {
  const out: Record<Id, number> = {};
  if (!parentIds.length) return out;
  const scope = await loadAccessScope(tx, actor);
  for (const t of await childTypes(tx, scope, defs)) {
    const boardIds = await listableBoardIds(tx, scope, t.id);
    if (!boardIds.length) continue;
    const counts = await groupCounts(tx, actor, { boardIds, filter: { op: "in", left: { attr: "parent" }, right: [...parentIds] } }, { attr: "parent" });
    for (const c of counts) if (typeof c.key === "string") out[c.key] = (out[c.key] ?? 0) + c.count;
  }
  return out;
}

export interface ChildPage { typeId: Id; cursor: string }
export interface Children {
  total?: number;
  more?: ChildPage[];
  rows: RecordRow[]; types: Record<Id, ObjectTypeDef>;
  /** Drawn read-only: the viewer has no grant to change them. */
  readOnly?: Id[];
  /**
   * By board id, where that board laid its card's top out; absent: the table's own (first status, person and
   * date).
   */
  headers?: Record<Id, string[]>;
}

/**
 * Oldest first. The parent is read first, so asking for the children of a record you can't read is
 * `not_found`.
 */
export async function loadChildren(tx: Tx, actor: Actor, parentId: Id, after?: ChildPage): Promise<Children> {
  const scope = await loadAccessScope(tx, actor);
  const parent = await getRecord(tx, actor, parentId, scope);
  const defs = await loadTypeDefs(tx, parent.record.objectTypeId);
  const rows: RecordRow[] = [];
  const types: Record<Id, ObjectTypeDef> = {};
  const more: ChildPage[] = [];
  for (const t of await childTypes(tx, scope, defs)) {
    if (after && after.typeId !== t.id) continue;
    const boardIds = await listableBoardIds(tx, scope, t.id);
    if (!boardIds.length) continue;
    const page = await listRecords(tx, actor, { boardIds, filter: { op: "eq", left: { attr: "parent" }, right: parentId }, sort: [{ operand: { attr: "created_at" }, dir: "asc" }], limit: MAX_LIMIT, cursor: after?.cursor });
    if (page.nextCursor) more.push({ typeId: t.id, cursor: page.nextCursor });
    // A field a rule hides isn't a column; one it makes read-only is marked.
    if (page.rows.length) { rows.push(...page.rows); types[t.id] = visibleDefs(scope, t); }
  }
  const readOnly = rows.filter((r) => { const p = grantOn(scope, r.boardId).preset; return p === null || p === "view_comment"; }).map((r) => r.id);
  const boardIds = [...new Set(rows.map((r) => r.boardId))];
  // Only fields the reader may see are sent, so a hidden field's key never leaves the server.
  const typeOf = new Map(rows.map((r) => [r.boardId, r.objectTypeId]));
  const seen = (boardId: Id, key: string) => !!types[typeOf.get(boardId)!]?.fields.some((f) => f.key === key);
  const headers = boardIds.length ? Object.fromEntries((await dbRows<{ id: Id; header: string[] }>(tx, sql`
    SELECT id, card -> 'header' AS header FROM board WHERE id = ANY(${`{${boardIds.join(",")}}`}::uuid[]) AND card ? 'header'`))
    .map((b) => [b.id, b.header.filter((k) => seen(b.id, k))])) : {};
  const total = more.length && !after ? (await childCounts(tx, actor, defs, [parentId]))[parentId] : undefined;
  return { rows, types, ...(total ? { total } : {}), ...(more.length ? { more } : {}), ...(readOnly.length ? { readOnly } : {}), ...(Object.keys(headers).length ? { headers } : {}) };
}

/** Hidden fields left out. */
export async function subItemTypes(tx: Tx, actor: Actor, defs: ObjectTypeDef): Promise<Array<{ name: string; fields: Array<{ key: string; name: string; type: string }> }>> {
  const scope = await loadAccessScope(tx, actor);
  return (await childTypes(tx, scope, defs)).map((t) => ({
    name: t.name,
    fields: t.fields.filter((f) => !f.archivedAt && !f.conversionId && !scope.rules.hidden.has(f.id) && fieldType(f.type).storage !== "none")
      .map((f) => ({ key: f.key, name: f.name, type: f.type })),
  }));
}

/** They can create there, and its type sits under this one; `own`, the record's, first. */
export async function subBoardsFor(tx: Tx, actor: Actor, defs: ObjectTypeDef, own: string): Promise<Array<{ key: string; name: string; typeName: string }>> {
  const scope = await loadAccessScope(tx, actor);
  const out: Array<{ key: string; name: string; typeName: string }> = [];
  const types = new Map((await childTypes(tx, scope, defs)).map((t) => [t.id, t]));
  for (const b of scope.boards.values()) {
    const p = scope.grants.get(b.id)?.preset;
    const t = types.get(b.objectTypeId);
    if (!t || b.archivedAt || (p !== "edit_all" && p !== "edit_content")) continue;
    out.push({ key: b.key, name: b.name, typeName: t.name });
  }
  return out.sort((a, b) => Number(b.key === own) - Number(a.key === own) || a.name.localeCompare(b.name, "en-GB"));
}
