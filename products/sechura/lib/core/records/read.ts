import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { canReadRecord, recordAccessView } from "@/lib/access/decision";
import { rows, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { loadTypeDefs, typeOfRecord } from "../defs";
import { notFound } from "../errors";
import { fieldType } from "../fields/registry";
import type { BoardRow, Id, ObjectTypeDef, RecordRow } from "../types";
import { loadRecords } from "./rows";
import { maskComputed } from "../computed/sources";

export interface LinkRef { id: Id; displayId: string; title: string; boardName?: string }
export interface RecordView {
  record: RecordRow;
  board: BoardRow;
  /** By link field key: READABLE, non-archived targets only. */
  links: Record<string, LinkRef[]>;
  /** Readable sub-records. */
  children: LinkRef[];
}

/**
 * `not_found` when the actor can't read it (no existence leak). Linked records and sub-records they can't
 * read are omitted, never masked. Run inside `withReadSnapshot`.
 */
export async function getRecord(tx: Tx, actor: Actor, recordId: Id, scopeIn?: AccessScope): Promise<RecordView> {
  const scope = scopeIn ?? (await loadAccessScope(tx, actor));
  const typeId = await typeOfRecord(tx, actor.principal.workspaceId, recordId);
  if (!typeId) throw notFound();
  const defs = await loadTypeDefs(tx, typeId);
  const [rec] = await loadRecords(tx, defs, [recordId]);
  if (!rec || !canReadRecord(scope, recordAccessView(defs, rec.row))) throw notFound();
  await maskComputed(tx, scope, defs, [rec]);

  const links: Record<string, LinkRef[]> = {};
  for (const f of defs.fields) {
    // A link field hidden from the reader has no key here either.
    if (f.archivedAt || fieldType(f.type).storage !== "link" || (!f.options.targetObjectTypeId && !f.options.targetBoardIds) || scope.rules.hidden.has(f.id)) continue;
    const inverse = f.options.inverseOf;
    const edges = await rows<{ other: Id }>(tx, inverse
      ? sql`SELECT from_record AS other FROM record_link WHERE field_id = ${inverse} AND to_record = ${recordId} ORDER BY created_at, id`
      : sql`SELECT to_record AS other FROM record_link WHERE field_id = ${f.id} AND from_record = ${recordId} ORDER BY position, id`);
    const ids = edges.map((e) => e.other);
    links[f.key] = f.options.targetBoardIds
      ? await readableRecordRefs(tx, scope, ids, f.options.targetBoardIds)
      : await readableRefs(tx, scope, await loadTypeDefs(tx, f.options.targetObjectTypeId!), ids);
  }

  const kids = await rows<{ id: Id; object_type_id: Id }>(tx, sql`
    SELECT id, object_type_id FROM record_index WHERE parent_id = ${recordId} ORDER BY id`);
  const children: LinkRef[] = [];
  const byType = new Map<Id, Id[]>();
  for (const k of kids) byType.set(k.object_type_id, [...(byType.get(k.object_type_id) ?? []), k.id]);
  for (const [t, ids] of byType) children.push(...(await readableRefs(tx, scope, await loadTypeDefs(tx, t), ids)));

  const [record] = await maskHiddenParents(tx, scope, [rec.row]);
  return { record: record!, board: scope.boards.get(rec.row.boardId)!, links, children };
}

/**
 * A hidden parent is omitted, never shown as a bare id: the same rule the `parent` attribute applies in
 * SQL. `depth` is left as is.
 */
export async function maskHiddenParents(tx: Tx, scope: AccessScope, recs: RecordRow[]): Promise<RecordRow[]> {
  const ids = [...new Set(recs.map((r) => r.parentId).filter((x): x is Id => !!x))];
  if (!ids.length) return recs;
  const types = await rows<{ id: Id; object_type_id: Id }>(tx, sql`
    SELECT id, object_type_id FROM record_index WHERE id = ANY(ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[])`);
  const byType = new Map<Id, Id[]>();
  for (const t of types) byType.set(t.object_type_id, [...(byType.get(t.object_type_id) ?? []), t.id]);
  const ok = new Set<Id>();
  for (const [t, tIds] of byType) {
    const defs = await loadTypeDefs(tx, t);
    for (const l of await loadRecords(tx, defs, tIds)) if (canReadRecord(scope, recordAccessView(defs, l.row))) ok.add(l.row.id);
  }
  return recs.map((r) => (r.parentId && !ok.has(r.parentId) ? { ...r, parentId: null } : r));
}

/** Only those the reader can open NOW, in the order asked; the rest are left out, never masked. */
export async function readableRecordRefs(tx: Tx, scope: AccessScope, ids: Id[], boards?: Id[]): Promise<LinkRef[]> {
  const uniq = [...new Set(ids.map((i) => i.toLowerCase()))].filter(isUuid);
  if (!uniq.length) return [];
  const types = await rows<{ id: Id; object_type_id: Id }>(tx, sql`
    SELECT id, object_type_id FROM record_index
    WHERE workspace_id = ${scope.actor.principal.workspaceId} AND id = ANY(ARRAY[${sql.join(uniq.map((i) => sql`${i}`), sql`, `)}]::uuid[])`);
  const byType = new Map<Id, Id[]>();
  for (const t of types) byType.set(t.object_type_id, [...(byType.get(t.object_type_id) ?? []), t.id]);
  const found = new Map<Id, LinkRef>();
  for (const [t, tIds] of byType) for (const r of await readableRefs(tx, scope, await loadTypeDefs(tx, t), tIds, boards)) found.set(r.id, r);
  return uniq.flatMap((id) => (found.has(id) ? [found.get(id)!] : []));
}

async function readableRefs(tx: Tx, scope: AccessScope, defs: ObjectTypeDef, ids: Id[], boards?: Id[]): Promise<LinkRef[]> {
  const loaded = await loadRecords(tx, defs, ids);
  const byId = new Map(loaded.map((l) => [l.row.id, l]));
  const out: LinkRef[] = [];
  for (const id of ids) {
    const l = byId.get(id);
    if (!l || l.row.archivedAt || (boards && (!boards.includes(l.row.boardId) || scope.boards.get(l.row.boardId)?.archivedAt)) || !canReadRecord(scope, recordAccessView(defs, l.row))) continue;
    const boardName = boards && scope.grants.has(l.row.boardId) ? scope.boards.get(l.row.boardId)?.name : undefined;
    out.push({ id, displayId: l.row.displayId, title: l.row.title, ...(boardName && { boardName }) });
  }
  return out;
}
