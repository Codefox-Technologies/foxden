import { sql } from "drizzle-orm";
import { noteTypeGeneration, oncePerSnapshot, one, rows, toDate, type Tx } from "@/lib/db/tx";
import { heldTypeDefs, takeTypeGateShared } from "./ddl/manager";
import { notFound } from "./errors";
import { normaliseTypeSettings } from "./roles";
import type { BoardRow, FieldDef, Id, ObjectTypeDef, StageDef } from "./types";

/**
 * Cached per (type id, schema_generation), read in the caller's transaction. Every change to a type, its
 * fields or its stages bumps the generation, so a stale entry is never served.
 */
const cache = new Map<string, ObjectTypeDef>();

interface TypeRow {
  id: Id; workspace_id: Id; key: string; name: string; number_prefix: string;
  allowed_parent_type_ids: Id[]; table_name: string; schema_generation: string;
  archived_at: Date | null; ot_xmin: string;
  settings: unknown;
}

export function loadTypeDefs(tx: Tx, objectTypeId: Id): Promise<ObjectTypeDef> {
  const held = heldTypeDefs(tx);
  if (held) {
    let d = held.get(objectTypeId);
    if (!d) held.set(objectTypeId, (d = readTypeDefs(tx, objectTypeId)));
    return d;
  }
  // A type's row versions can't move within one read snapshot.
  return oncePerSnapshot(tx, loadTypeDefs, objectTypeId, () => readTypeDefs(tx, objectTypeId));
}

const TYPE_ROW = sql`
  SELECT ot.*, ot.xmin::text AS ot_xmin FROM object_type ot`;

/** One check of the types' versions instead of one each. */
export async function loadWorkspaceTypeDefs(tx: Tx, workspaceId: Id): Promise<ObjectTypeDef[]> {
  const out: ObjectTypeDef[] = [];
  for (const t of await rows<TypeRow>(tx, sql`${TYPE_ROW} WHERE ot.workspace_id = ${workspaceId} ORDER BY ot.id`))
    out.push(await oncePerSnapshot(tx, loadTypeDefs, t.id, () => defsOf(tx, t)));
  return out;
}

async function readTypeDefs(tx: Tx, objectTypeId: Id): Promise<ObjectTypeDef> {
  const t = await one<TypeRow>(tx, sql`${TYPE_ROW} WHERE ot.id = ${objectTypeId}`);
  if (!t) throw notFound("object type");
  return defsOf(tx, t);
}

async function defsOf(tx: Tx, t: TypeRow): Promise<ObjectTypeDef> {
  const objectTypeId = t.id;
  noteTypeGeneration(tx, t.id, Number(t.schema_generation));
  // The row version's xmin is in the key too: a transaction that bumps the
  // generation and then ROLLS BACK (a change-set preview, a failed apply)
  // must never leave an entry that a later, committed bump would hit.
  const cacheKey = `${t.id}:${t.schema_generation}:${t.ot_xmin}`;
  const hit = cache.get(cacheKey);
  if (hit) return hit;

  const [fields, stages] = await Promise.all([
    rows<Record<string, unknown>>(tx, sql`
      SELECT * FROM field WHERE object_type_id = ${objectTypeId} AND dropped_at IS NULL ORDER BY position, id`),
    rows<Record<string, unknown>>(tx, sql`
      SELECT s.* FROM stage s JOIN field f ON f.id = s.field_id
      WHERE f.object_type_id = ${objectTypeId} AND f.dropped_at IS NULL ORDER BY s.position, s.id`),
  ]);

  const stageMap = new Map<Id, StageDef[]>();
  for (const s of stages) {
    const def: StageDef = {
      id: s.id as Id, fieldId: s.field_id as Id, key: s.key as string, label: s.label as string,
      colour: s.colour as string, position: s.position as number, category: s.category as StageDef["category"],
      entryRule: (s.entry_rule as StageDef["entryRule"]) ?? null, archivedAt: toDate(s.archived_at),
    };
    const list = stageMap.get(def.fieldId) ?? [];
    list.push(def);
    stageMap.set(def.fieldId, list);
  }

  const defs: ObjectTypeDef = {
    id: t.id, workspaceId: t.workspace_id, key: t.key, name: t.name, numberPrefix: t.number_prefix,
    allowedParentTypeIds: t.allowed_parent_type_ids, tableName: t.table_name,
    schemaGeneration: Number(t.schema_generation), archivedAt: toDate(t.archived_at),
    fields: fields.map(fieldDefFrom),
    stages: stageMap,
    settings: normaliseTypeSettings(t.settings),
  };
  cache.set(cacheKey, defs);
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
  return defs;
}

function fieldDefFrom(f: Record<string, unknown>): FieldDef {
  return {
    id: f.id as Id, objectTypeId: f.object_type_id as Id, key: f.key as string, name: f.name as string,
    type: f.type as FieldDef["type"], options: (f.options as FieldDef["options"]) ?? {},
    required: f.required as boolean, isUnique: f.is_unique as boolean,
    defaultValue: f.default_value ?? null, validation: (f.validation as FieldDef["validation"]) ?? null,
    locked: f.locked as boolean, position: f.position as number,
    columnName: (f.column_name as string | null) ?? null,
    conversionId: (f.conversion_id as Id | null) ?? null, archivedAt: toDate(f.archived_at),
    description: (f.description as string | null) ?? null,
  };
}

/** Writers: take the shared gate, THEN read definitions (they are then current until commit). */
export function loadTypeDefsForWrite(tx: Tx, objectTypeId: Id): Promise<ObjectTypeDef> {
  return oncePerSnapshot(tx, loadTypeDefsForWrite, objectTypeId, async () => {
    await takeTypeGateShared(tx, objectTypeId);
    return loadTypeDefs(tx, objectTypeId);
  });
}

/** Local fast path; the generation/revision key already makes stale entries unreachable. */
export function invalidateTypeDefs(objectTypeId: Id): void {
  for (const k of cache.keys()) if (k.startsWith(`${objectTypeId}:`)) cache.delete(k);
}

export function fieldByKey(defs: ObjectTypeDef, key: string, opts: { includeArchived?: boolean } = {}): FieldDef | undefined {
  const f = defs.fields.find((x) => x.key === key);
  if (!f || (f.archivedAt && !opts.includeArchived)) return undefined;
  return f;
}

export function boardRowFrom(b: Record<string, unknown>): BoardRow {
  return {
    id: b.id as Id, workspaceId: b.workspace_id as Id, objectTypeId: b.object_type_id as Id,
    key: b.key as string, name: b.name as string, ownerId: b.owner_id as Id,
    visibility: b.visibility as BoardRow["visibility"], editPreset: b.edit_preset as BoardRow["editPreset"],
    isReference: b.is_reference as boolean, archivedAt: toDate(b.archived_at),
    look: (b.look as BoardRow["look"]) ?? null, folderId: (b.folder_id as Id | null) ?? null, railPosition: (b.rail_position as number | null) ?? null,
    clientAccountId: (b.client_account_id as Id | null) ?? null,
  };
}

/** The object type of a record (record_index is immutable in type), or undefined. */
export async function typeOfRecord(tx: Tx, workspaceId: Id, recordId: Id): Promise<Id | undefined> {
  const r = await one<{ object_type_id: Id }>(tx, sql`
    SELECT object_type_id FROM record_index WHERE id = ${recordId} AND workspace_id = ${workspaceId}`);
  return r?.object_type_id;
}
