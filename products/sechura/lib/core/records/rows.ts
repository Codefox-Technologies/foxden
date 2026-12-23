import { sql, type SQL } from "drizzle-orm";
import { rows, toDate, type Tx } from "@/lib/db/tx";
import { ident, normColumnOf, srcColumnOf } from "../ddl/manager";
import { fieldType, isComputed, specFor } from "../fields/registry";
import { normaliseForIndex } from "../normalise";
import type { FieldDef, Id, ObjectTypeDef, RecordRow } from "../types";

/**
 * Values have two forms. Stored: what the column or side table holds (stage ids, choice ids), keyed by field
 * id; history records this. API: what leaves the system, keyed by field KEY (status → stage key).
 */
export interface LoadedRecord {
  row: RecordRow;
  stored: Map<Id, unknown>;
  /** Null if never computed. */
  sources: Map<Id, string | null>;
}

/** Fields with a value (live, not archived, not a button). */
export const valueFields = (defs: ObjectTypeDef): FieldDef[] =>
  defs.fields.filter((f) => !f.archivedAt && fieldType(f.type).storage !== "none");

/** Without one, the record_multi read is skipped. */
export const hasMultiValues = (defs: ObjectTypeDef): boolean => valueFields(defs).some((f) => fieldType(f.type).storage === "multi");

/** `FROM <table> <alias> JOIN record_index <alias>_ri` */
export function fromType(defs: ObjectTypeDef, alias = "r"): SQL {
  return sql`${ident(defs.tableName)} ${sql.identifier(alias)} JOIN record_index ${sql.identifier(`${alias}_ri`)} ON ${sql.identifier(`${alias}_ri`)}.id = ${sql.identifier(alias)}.id`;
}

/** The select list for a full record row, columns cast to stable wire forms. */
export function selectRecord(defs: ObjectTypeDef, alias = "r"): SQL {
  const a = sql.identifier(alias);
  const ri = sql.identifier(`${alias}_ri`);
  const cols: SQL[] = [
    sql`${a}.id, ${a}.workspace_id, ${a}.board_id, ${a}.number::text AS number, ${a}.title, ${a}.client_account_id,
        ${a}.version::text AS version, ${a}.archived_at, ${a}.created_by, ${a}.created_at, ${a}.updated_by, ${a}.updated_at,
        ${a}.rank, ${ri}.parent_id, ${ri}.depth, ${ri}.client_hidden`,
  ];
  for (const f of valueFields(defs)) {
    if (!f.columnName) continue;
    const c = sql`${a}.${ident(f.columnName)}`;
    const kind = specFor(f).kind;
    const expr =
      kind === "date" || kind === "number" || kind === "integer" ? sql`${c}::text`
      : kind === "daterange" ? sql`CASE WHEN ${c} IS NULL THEN NULL ELSE json_build_object('start', lower(${c})::text, 'end', (upper(${c}) - 1)::text) END`
      : c;
    cols.push(sql`${expr} AS ${ident(f.columnName)}`);
    if (isComputed(f)) cols.push(sql`${a}.${ident(srcColumnOf(f.columnName))}::text AS ${ident(srcColumnOf(f.columnName))}`);
  }
  return sql.join(cols, sql`, `);
}

/** Multi-valued values for a page of records: recordId → fieldId → ids in ordinal order. */
export async function loadMulti(tx: Tx, recordIds: Id[]): Promise<Map<Id, Map<Id, Id[]>>> {
  const out = new Map<Id, Map<Id, Id[]>>();
  if (!recordIds.length) return out;
  const r = await rows<{ record_id: Id; field_id: Id; value: Id }>(tx, sql`
    SELECT record_id, field_id, value FROM record_multi
    WHERE record_id = ANY(ARRAY[${sql.join(recordIds.map((id) => sql`${id}`), sql`, `)}]::uuid[])
    ORDER BY record_id, field_id, ordinal`);
  for (const x of r) {
    const byField = out.get(x.record_id) ?? new Map<Id, Id[]>();
    const list = byField.get(x.field_id) ?? [];
    list.push(x.value);
    byField.set(x.field_id, list);
    out.set(x.record_id, byField);
  }
  return out;
}

/** Stored value → API value. */
export function toApi(defs: ObjectTypeDef, f: FieldDef, stored: unknown): unknown {
  if (stored === null || stored === undefined) return f.type === "checkbox" ? false : fieldType(f.type).multi ? [] : null;
  if (f.type === "status") return defs.stages.get(f.id)?.find((s) => s.id === stored)?.key ?? null;
  return stored;
}

function storedFromColumn(f: FieldDef, raw: unknown): unknown {
  if (raw === null || raw === undefined) return null;
  const kind = specFor(f).kind;
  if (kind === "number" || kind === "integer") return Number(raw);
  if (kind === "datetime") return toDate(raw)!.toISOString();
  return raw;
}

export function mapRecord(defs: ObjectTypeDef, raw: Record<string, unknown>, multi: Map<Id, Id[]> | undefined): LoadedRecord {
  const stored = new Map<Id, unknown>();
  const sources = new Map<Id, string | null>();
  const values: Record<string, unknown> = {};
  for (const f of valueFields(defs)) {
    const spec = fieldType(f.type);
    let v: unknown = null;
    if (f.columnName && isComputed(f)) sources.set(f.id, (raw[srcColumnOf(f.columnName)] as string | null) ?? null);
    if (f.columnName) v = storedFromColumn(f, raw[f.columnName]);
    else if (spec.storage === "multi") v = multi?.get(f.id) ?? null;
    else continue; // links are not values; see RecordView.links
    stored.set(f.id, v);
    values[f.key] = toApi(defs, f, v);
  }
  const number = Number(raw.number);
  return {
    stored, sources,
    row: {
      id: raw.id as Id, workspaceId: raw.workspace_id as Id, boardId: raw.board_id as Id, objectTypeId: defs.id,
      parentId: (raw.parent_id as Id | null) ?? null, depth: Number(raw.depth ?? 0),
      number, displayId: `${defs.numberPrefix}-${number}`, title: raw.title as string,
      clientAccountId: (raw.client_account_id as Id | null) ?? null, clientHidden: raw.client_hidden === true, values,
      version: Number(raw.version), archivedAt: toDate(raw.archived_at),
      createdBy: raw.created_by as Id, createdAt: toDate(raw.created_at)!,
      updatedBy: raw.updated_by as Id, updatedAt: toDate(raw.updated_at)!,
      rank: raw.rank as string,
    },
  };
}

/** Loads records of one type by id (no access check; callers apply it). */
export async function loadRecords(tx: Tx, defs: ObjectTypeDef, ids: Id[], opts: { lock?: boolean | "share" } = {}): Promise<LoadedRecord[]> {
  if (!ids.length) return [];
  const idList = sql`ARRAY[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::uuid[]`;
  // FOR NO KEY UPDATE, never FOR UPDATE: the latter conflicts with FK checks (KEY SHARE) from links and events
  // and deadlocks.
  const raw = await rows<Record<string, unknown>>(tx, sql`
    SELECT ${selectRecord(defs)} FROM ${fromType(defs)}
    WHERE r.id = ANY(${idList}) ORDER BY r.id ${opts.lock ? (opts.lock === "share" ? sql`FOR SHARE OF r` : sql`FOR NO KEY UPDATE OF r`) : sql``}`);
  const multi = hasMultiValues(defs) ? await loadMulti(tx, raw.map((r) => r.id as Id)) : new Map<Id, Map<Id, Id[]>>();
  return raw.map((r) => mapRecord(defs, r, multi.get(r.id as Id)));
}

export function columnValue(f: FieldDef, stored: unknown): SQL {
  const kind = specFor(f).kind;
  if (stored === null || stored === undefined) return f.type === "checkbox" ? sql`false` : sql`NULL`;
  switch (kind) {
    case "text": return sql`${stored as string}::text`;
    case "number": return sql`${String(stored)}::numeric`;
    case "integer": return f.type === "currency" ? sql`${String(stored)}::bigint` : sql`${String(stored)}::numeric`;
    case "ref": return sql`${stored as string}::uuid`;
    case "bool": return sql`${stored as boolean}::boolean`;
    case "date": return sql`${stored as string}::date`;
    case "datetime": return sql`${stored as string}::timestamptz`;
    case "daterange": {
      const r = stored as { start: string; end: string };
      return sql`daterange(${r.start}::date, ${r.end}::date, '[]')`;
    }
    case "json": return sql`${JSON.stringify(stored)}::jsonb`;
    default: throw new Error(`field ${f.key} has no column`);
  }
}

/** `col = value[, n_col = normalised]` assignments for one field. */
export function columnAssignments(f: FieldDef, stored: unknown): SQL[] {
  const col = f.columnName!;
  const out = [sql`${ident(col)} = ${columnValue(f, stored)}`];
  if (specFor(f).norm) {
    const n = typeof stored === "string" ? normaliseForIndex(stored) : null;
    out.push(sql`${ident(normColumnOf(col))} = ${n}::text`);
  }
  return out;
}

/** Column names + values for an INSERT. */
export function columnInserts(f: FieldDef, stored: unknown): Array<[SQL, SQL]> {
  const col = f.columnName!;
  const out: Array<[SQL, SQL]> = [[ident(col), columnValue(f, stored)]];
  if (specFor(f).norm) {
    const n = typeof stored === "string" ? normaliseForIndex(stored) : null;
    out.push([ident(normColumnOf(col)), sql`${n}::text`]);
  }
  return out;
}

export async function writeMulti(tx: Tx, recordId: Id, fieldId: Id, ids: Id[] | null): Promise<void> {
  await tx.execute(sql`DELETE FROM record_multi WHERE record_id = ${recordId} AND field_id = ${fieldId}`);
  if (!ids?.length) return;
  await tx.execute(sql`
    INSERT INTO record_multi (record_id, field_id, ordinal, value)
    VALUES ${sql.join(ids.map((v, i) => sql`(${recordId}, ${fieldId}, ${i}, ${v})`), sql`, `)}`);
}
