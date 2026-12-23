import { sql, type SQL } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { hexOf } from "@/lib/ids";
import { FIELD_TYPES, isComputedType, specFor } from "../fields/registry";
import type { FieldOptions, FieldTypeKey, Id, ObjectTypeDef } from "../types";

/**
 * The ONLY module that changes the shape of a per-type record table. Every function runs inside the
 * caller's transaction, after it has taken the workspace config lock and this type's EXCLUSIVE gate.
 * Names come from immutable ids, never keys, so renames touch no DDL: table rec_<type>; columns f_<field>
 * (value), n_<field> (normalise(value), COLLATE "C"), s_<field> (a computed value's source set); indexes
 * ix_<field> (filter/sort), ux_<field> (unique).
 * Record writers hold the SHARED advisory gate for the whole command and read definitions after taking it.
 * Not a row lock on object_type: a waiting row lock was starved by writers.
 * The tables belong to the NOLOGIN role `wl_ddl`. The app is its member WITH INHERIT FALSE, and only
 * `asDdlOwner` sets that role.
 */

export const tableNameFor = (objectTypeId: Id): string => `rec_${hexOf(objectTypeId)}`;
export const columnNameFor = (fieldId: Id): string => `f_${hexOf(fieldId)}`;
export const normColumnOf = (columnName: string): string => `n_${columnName.slice(2)}`;
/** A computed field's source-set column. */
export const srcColumnOf = (columnName: string): string => `s_${columnName.slice(2)}`;
const indexNameOf = (columnName: string): string => `ix_${columnName.slice(2)}`;
const uniqueIndexNameOf = (columnName: string): string => `ux_${columnName.slice(2)}`;

const SAFE_IDENT = /^(rec|f|n|s|ix|ux)_[0-9a-f]{32}$/;
/** Identifiers are generated, but assert anyway: nothing else reaches DDL text. */
export function ident(name: string): SQL {
  if (!SAFE_IDENT.test(name)) throw new Error(`Refusing unsafe identifier ${name}`);
  return sql`${sql.identifier(name)}`;
}

/**
 * The transaction holds the workspace's config lock, so a definition it read stays true until it bumps
 * that type itself, and a gate it holds needs no asking again.
 */
const held = new WeakMap<object, { defs: Map<Id, Promise<ObjectTypeDef>>; gates: Set<Id> }>();
export const holdTypes = (tx: Tx): unknown => held.set(tx, { defs: new Map(), gates: new Set() });
export const heldTypeDefs = (tx: Tx): Map<Id, Promise<ObjectTypeDef>> | undefined => held.get(tx)?.defs;

const gateKey = (objectTypeId: Id) => sql`hashtextextended(${"work_gate:" + objectTypeId}, 0)`;

/** Record writers: shared side, held to commit. */
export async function takeTypeGateShared(tx: Tx, objectTypeId: Id): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(${gateKey(objectTypeId)})`);
}

/** DDL and conversion activation: exclusive side, held to commit. */
export async function takeTypeGateExclusive(tx: Tx, objectTypeId: Id): Promise<void> {
  if (held.get(tx)?.gates.has(objectTypeId)) return;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${gateKey(objectTypeId)})`);
  held.get(tx)?.gates.add(objectTypeId);
}

/**
 * Only DDL may run inside: wl_ddl reads and writes no row. On an error Postgres restores the role with the
 * aborted transaction. The lock_timeout is bounded because a queued ALTER blocks every later reader too.
 */
async function asDdlOwner<T>(tx: Tx, fn: () => Promise<T>): Promise<T> {
  const [me] = (await tx.execute(sql`SELECT current_user::text AS u, set_config('lock_timeout', '5s', true), set_config('role', 'wl_ddl', true)`)) as unknown as Array<{ u: string }>;
  const out = await fn();
  await tx.execute(sql`SET LOCAL ROLE ${sql.identifier(me!.u)}`);
  return out;
}

export async function createTypeTable(tx: Tx, objectTypeId: Id): Promise<string> {
  const table = tableNameFor(objectTypeId);
  const t = ident(table);
  await asDdlOwner(tx, async () => {
    await tx.execute(sql`
      CREATE TABLE ${t} (
        id                 uuid PRIMARY KEY REFERENCES record_index(id) ON DELETE CASCADE,
        workspace_id       uuid NOT NULL REFERENCES workspace(id),
        board_id           uuid NOT NULL REFERENCES board(id),
        number             bigint NOT NULL UNIQUE,
        title              text NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
        title_norm         text COLLATE "C" NOT NULL,
        client_account_id  uuid REFERENCES client_account(id),
        version            bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
        archived_at        timestamptz,
        created_by         uuid NOT NULL REFERENCES principal(id),
        created_at         timestamptz NOT NULL DEFAULT now(),
        updated_by         uuid NOT NULL REFERENCES principal(id),
        updated_at         timestamptz NOT NULL DEFAULT now(),
        rank               text COLLATE "C" NOT NULL
      )`);
    await tx.execute(sql`CREATE INDEX ${sql.identifier(`${table}_board`)} ON ${t} (board_id, id) WHERE archived_at IS NULL`);
    // lib/core/records/rank.ts; migration 0067 for older tables.
    await tx.execute(sql`CREATE UNIQUE INDEX ${sql.identifier(`${table}_rank`)} ON ${t} (board_id, rank)`);
    await tx.execute(sql`CREATE INDEX ${sql.identifier(`${table}_title`)} ON ${t} (title_norm, id)`);
    // The app's DML comes from wl_ddl's default privileges, migration 0039.
    await tx.execute(sql`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY`);
    await tx.execute(sql`CREATE POLICY wl_app_all ON ${t} TO wl_app USING (true) WITH CHECK (true)`);
  });
  return table;
}

/** Whether a field type gets its own column, and which. A computed field's depends on its options. */
export function columnSpec(type: FieldTypeKey, options: FieldOptions = {}): { sqlType: string; norm: boolean; indexed: boolean } | null {
  const spec = specFor({ type, options });
  if (spec.storage !== "column" || !spec.sqlType) return null;
  // Free text and JSON aren't worth a btree.
  const indexed = type !== "long_text" && spec.kind !== "json";
  return { sqlType: spec.sqlType, norm: spec.norm, indexed };
}

/**
 * Null for types stored in side tables (multi / link) or not at all. A nullable column with no or a
 * constant default is a catalog-only change: no table rewrite.
 */
export async function addFieldColumn(
  tx: Tx,
  table: string,
  field: { id: Id; type: FieldTypeKey; isUnique: boolean; options?: FieldOptions },
): Promise<string | null> {
  const spec = columnSpec(field.type, field.options);
  if (!spec) return null;
  const col = columnNameFor(field.id);
  const t = ident(table);
  const add = [sql`ADD COLUMN ${ident(col)} ${sql.raw(spec.sqlType)}`];
  if (spec.norm) add.push(sql`ADD COLUMN ${ident(normColumnOf(col))} text COLLATE "C"`);
  if (isComputedType(field.type)) add.push(sql`ADD COLUMN ${ident(srcColumnOf(col))} bigint`);
  const index = fieldIndex(table, col, field.type, field.isUnique, field.options);
  await asDdlOwner(tx, async () => {
    await tx.execute(sql`ALTER TABLE ${t} ${sql.join(add, sql`, `)}`);
    if (index) await tx.execute(index);
  });
  return col;
}

/** On its match column. */
function fieldIndex(table: string, col: string, type: FieldTypeKey, isUnique: boolean, options?: FieldOptions): SQL | null {
  const spec = columnSpec(type, options);
  if (!spec) return null;
  const matchCol = ident(spec.norm ? normColumnOf(col) : col);
  if (isUnique) return sql`CREATE UNIQUE INDEX ${ident(uniqueIndexNameOf(col))} ON ${ident(table)} (${matchCol})`;
  return spec.indexed ? sql`CREATE INDEX ${ident(indexNameOf(col))} ON ${ident(table)} (${matchCol}, id)` : null;
}

export async function createFieldIndexes(tx: Tx, table: string, col: string, type: FieldTypeKey, isUnique: boolean, options?: FieldOptions): Promise<void> {
  const index = fieldIndex(table, col, type, isUnique, options);
  if (index) await asDdlOwner(tx, () => tx.execute(index));
}

export async function dropFieldIndexes(tx: Tx, col: string): Promise<void> {
  await asDdlOwner(tx, async () => {
    await tx.execute(sql`DROP INDEX IF EXISTS ${ident(indexNameOf(col))}`);
    await tx.execute(sql`DROP INDEX IF EXISTS ${ident(uniqueIndexNameOf(col))}`);
  });
}

/** For conversions into or out of the text family. */
export async function addNormColumn(tx: Tx, table: string, col: string): Promise<void> {
  await asDdlOwner(tx, () => tx.execute(sql`ALTER TABLE ${ident(table)} ADD COLUMN ${ident(normColumnOf(col))} text COLLATE "C"`));
}
export async function dropNormColumn(tx: Tx, table: string, col: string): Promise<void> {
  await asDdlOwner(tx, () => tx.execute(sql`ALTER TABLE ${ident(table)} DROP COLUMN IF EXISTS ${ident(normColumnOf(col))}`));
}

export async function dropFieldColumn(tx: Tx, table: string, columnName: string, type: FieldTypeKey): Promise<void> {
  const t = ident(table);
  await asDdlOwner(tx, async () => {
    if (columnSpec(type)?.norm || isComputedType(type)) await tx.execute(sql`ALTER TABLE ${t} DROP COLUMN IF EXISTS ${ident(normColumnOf(columnName))}`);
    if (isComputedType(type)) await tx.execute(sql`ALTER TABLE ${t} DROP COLUMN IF EXISTS ${ident(srcColumnOf(columnName))}`);
    await tx.execute(sql`ALTER TABLE ${t} DROP COLUMN ${ident(columnName)}`);
  });
}

const REGISTRY_SQL_TYPES = new Set(FIELD_TYPES.flatMap((t) => { const c = columnSpec(t); return c ? [c.sqlType] : []; }));

/**
 * The caller owns everything around it: staged values, the norm column, indexes, events,
 * `schema_generation`. Build `using` with `ident(columnName)`.
 */
export async function alterFieldColumnType(
  tx: Tx, table: string, columnName: string, sqlType: string, using: SQL,
  opts: { normUsing?: SQL; bumpVersionWhen?: SQL } = {},
): Promise<void> {
  // `sqlType` is spliced raw: only a registry column type may reach it.
  if (!REGISTRY_SQL_TYPES.has(sqlType)) throw new Error(`alterFieldColumnType: ${sqlType} isn't a registry column type`);
  // One statement, so the table is rewritten once. Every USING sees the OLD row: `normUsing` fills the
  // (already added) normalised column, `bumpVersionWhen` bumps `version` where the value changes.
  const clauses: SQL[] = [sql`ALTER COLUMN ${ident(columnName)} TYPE ${sql.raw(sqlType)} USING ${using}`];
  if (opts.normUsing) clauses.push(sql`ALTER COLUMN ${ident(normColumnOf(columnName))} TYPE text COLLATE "C" USING ${opts.normUsing}`);
  if (opts.bumpVersionWhen) clauses.push(sql`ALTER COLUMN version TYPE bigint USING version + CASE WHEN ${opts.bumpVersionWhen} THEN 1 ELSE 0 END`);
  await asDdlOwner(tx, () => tx.execute(sql`ALTER TABLE ${ident(table)} ${sql.join(clauses, sql`, `)}`));
}

/** Every DDL change does, in the same transaction. */
export async function bumpSchemaGeneration(tx: Tx, objectTypeId: Id): Promise<void> {
  await tx.execute(sql`UPDATE object_type SET schema_generation = schema_generation + 1 WHERE id = ${objectTypeId}`);
  held.get(tx)?.defs.delete(objectTypeId);
}
