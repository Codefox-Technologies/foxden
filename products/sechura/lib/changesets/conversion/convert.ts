import { sql, type SQL } from "drizzle-orm";
import type { AccessScope } from "@/lib/access/boards";
import { recordReadPredicate } from "@/lib/access/predicate";
import {
  addFieldColumn, addNormColumn, alterFieldColumnType, bumpSchemaGeneration, columnSpec, createFieldIndexes,
  dropFieldColumn, dropFieldIndexes, dropNormColumn, ident, normColumnOf,
} from "@/lib/core/ddl/manager";
import { invalidateTypeDefs } from "@/lib/core/defs";
import { DomainError } from "@/lib/core/errors";
import { fieldType } from "@/lib/core/fields/registry";
import { normaliseForIndex } from "@/lib/core/normalise";
import { reindexSearchField } from "@/lib/core/search/sync";
import { emitProjection } from "@/lib/portal/projection";
import type { FieldDef, FieldOptions, FieldTypeKey, Id, ObjectTypeDef } from "@/lib/core/types";
import { one, pgCode, rows, withCommandTx, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import {
  choiceMap, columnRule, fromStoredJson, inMatrix, lit, mapper, nullRule, shapeOf, storedJson, targetDef,
  type ColumnRule, type Shape,
} from "./rules";

/**
 * The caller must hold the workspace config lock and the type's EXCLUSIVE gate for the whole transaction,
 * so no record of the type is written while this runs. Any failure throws and everything rolls back.
 * The dry run and the apply share one query, built from ./rules.ts.
 */

export interface ConversionExample { recordId: Id; displayId: string; before: unknown; after: unknown; reason: string | null }
export interface ConversionReport {
  field: string; objectType: string; from: FieldTypeKey; to: FieldTypeKey;
  /** Records holding a value (or a restorable one). */
  records: number;
  converted: number; unchanged: number; lossy: number; failed: number; restored: number;
  /** Rollback only: records edited since the conversion being undone; their later value is kept. */
  keptLaterEdits: number;
  examples: { converted: ConversionExample[]; lossy: ConversionExample[]; failed: ConversionExample[]; restored: ConversionExample[] };
  /** Values shared by more than one record under a unique field (apply fails if any). */
  uniqueCollisionCount: number;
  /** Only where every record sharing one is readable by the viewers. */
  uniqueCollisions: string[];
  expectedBlockingMs: number;
  requiresMaintenanceWindow: boolean;
}

export interface ConversionRequest {
  field: FieldDef;
  toType: FieldTypeKey;
  options: FieldOptions;
  /** Rollback: the conversion whose before-values to restore. */
  restoreFrom?: { id: Id } | null;
  /**
   * Everyone who will see the report. Examples and samples come only from records every one of them can
   * read; counts cover every record. Empty: an internal run, no filter.
   */
  viewers?: AccessScope[];
}

/** The viewers' read predicate over `vt`, a row of the type's table (null: no filter). */
function viewersCanRead(defs: ObjectTypeDef, viewers: AccessScope[] | undefined): SQL | null {
  if (!viewers?.length) return null;
  return sql.join(viewers.map((v) => recordReadPredicate(v, defs, "vt")), sql` AND `);
}

/**
 * Blocking-time model for the review screen, measured at 0.041 ms/record and rounded up. Above the 30 s
 * budget the apply needs a declared maintenance window.
 */
export const ACTIVATION_BUDGET_MS = 30_000;
/** Tests lower it rather than build 700k-record tables. */
export const CONVERSION_BUDGET = { activationMs: ACTIVATION_BUDGET_MS };
export const CONVERSION_MS_PER_RECORD = 0.045;
export const CONVERSION_BASE_MS = 150;
export const estimateBlockingMs = (records: number) => Math.round(CONVERSION_BASE_MS + records * CONVERSION_MS_PER_RECORD);

const EXAMPLES = 5;

async function timezoneOf(tx: Tx, workspaceId: Id): Promise<string> {
  return (await one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${workspaceId}`))?.timezone ?? "Europe/London";
}

interface Plan {
  shape: Shape;
  from: FieldDef;
  to: FieldDef;
  table: SQL;
  rule: ColumnRule | null;
  query: SQL;       // (record_id, board_id, num, before, after, status, reason) for every affected record
}

/** Starts at the conversion out of the requested type, even if other conversions followed it. */
export async function conversionToRestore(tx: Tx, fieldId: Id, type: string) {
  return (await one<{ id: Id }>(tx, sql`
    SELECT id FROM field_conversion WHERE field_id = ${fieldId} AND from_type = ${type}
    ORDER BY config_revision DESC, id DESC LIMIT 1`)) ?? null;
}

/**
 * A conversion reserves event IDs before history expansion, so read both stores in that order. A step that
 * kept the same JSON has no event: the first changed step still carries the original value. An actual edit
 * takes priority.
 */
function restoreHistory(field: FieldDef, conversionId: Id): SQL {
  const fid = sql`${lit(field.id)}::uuid`;
  return sql`
    WITH start AS (SELECT config_revision FROM field_conversion WHERE id = ${lit(conversionId)}::uuid),
    history AS (
      SELECT e.id, e.record_id, ef.before, e.kind = 'converted' AS converted
      FROM record_event e JOIN record_event_field ef ON ef.event_id = e.id AND ef.field_id = ${fid}
      WHERE e.config_revision >= (SELECT config_revision FROM start)
      UNION ALL
      SELECT s.event_id, s.record_id, s.before, true
      FROM field_conversion_change s JOIN field_conversion fc ON fc.id = s.conversion_id AND fc.field_id = ${fid}
      WHERE s.event_id IS NOT NULL AND fc.config_revision >= (SELECT config_revision FROM start)
    )
    SELECT DISTINCT ON (record_id) record_id, before, converted, bool_or(NOT converted) OVER (PARTITION BY record_id) AS edited
    FROM history ORDER BY record_id, id`;
}

function plan(defs: ObjectTypeDef, req: ConversionRequest, timezone: string): Plan {
  const from = req.field;
  const to = targetDef(from, req.toType, req.options);
  const shape = shapeOf(from.type, to.type);
  const table = ident(defs.tableName);
  const fid = sql`${lit(from.id)}::uuid`;
  let base: SQL;
  let rule: ColumnRule | null = null;

  if (shape === "column") {
    const c = sql`r.${ident(from.columnName!)}`;
    const n = columnSpec(from.type)?.norm ? sql`r.${ident(normColumnOf(from.columnName!))}` : null;
    rule = inMatrix(from.type, to.type) ? columnRule(from, to, { c, n, timezone }) : nullRule(to);
    // OFFSET 0 keeps the lateral from being flattened back into every use.
    const once = inMatrix(from.type, to.type) ? columnRule(from, to, { c, n, timezone, vRef: sql`x.v` }) : rule;
    base = sql`
      SELECT r.id AS record_id, ${storedJson(from.type, c)} AS before, ${storedJson(to.type, sql`x.v`)} AS after,
             ${once.status} AS status, ${once.reason} AS reason
      FROM ${table} r CROSS JOIN LATERAL (SELECT ${rule.value} AS v OFFSET 0) x WHERE ${c} IS NOT NULL`;
  } else if (shape === "to_multi") {
    const c = sql`r.${ident(from.columnName!)}`;
    const m = inMatrix(from.type, to.type) ? mapper(from, to)(c) : sql`NULL::uuid`;
    base = sql`
      SELECT r.id AS record_id, ${storedJson(from.type, c)} AS before,
             CASE WHEN x.m IS NULL THEN NULL ELSE jsonb_build_array(x.m::text) END AS after,
             CASE WHEN x.m IS NULL THEN 'failed' ELSE 'ok' END AS status,
             CASE WHEN x.m IS NULL THEN 'The value has no match in the new field' END AS reason
      FROM ${table} r CROSS JOIN LATERAL (SELECT ${m} AS m) x WHERE ${c} IS NOT NULL`;
  } else if (shape === "from_multi") {
    const m = inMatrix(from.type, to.type) ? mapper(from, to)(sql`agg.first`) : sql`NULL::uuid`;
    base = sql`
      SELECT agg.record_id, agg.before, to_jsonb(x.m::text) AS after,
             CASE WHEN x.m IS NULL THEN 'failed' WHEN agg.n > 1 THEN 'lossy' ELSE 'ok' END AS status,
             CASE WHEN x.m IS NULL THEN 'The first value has no match in the new field'
                  WHEN agg.n > 1 THEN 'Kept the first of ' || agg.n || ' values' END AS reason
      FROM (SELECT record_id, jsonb_agg(value::text ORDER BY ordinal) AS before,
                   (array_agg(value ORDER BY ordinal))[1] AS first, count(*) AS n
            FROM record_multi WHERE field_id = ${fid} GROUP BY record_id) agg
      CROSS JOIN LATERAL (SELECT ${m} AS m) x`;
  } else {
    const m = mapper(from, to)(sql`rm.value`);
    base = sql`
      SELECT agg.record_id, agg.before, mp.after,
             CASE WHEN COALESCE(mp.kept, 0) = 0 THEN 'failed' WHEN mp.kept < agg.n THEN 'lossy' ELSE 'ok' END AS status,
             CASE WHEN COALESCE(mp.kept, 0) = 0 THEN 'No value has a match in the new field'
                  WHEN mp.kept < agg.n THEN (agg.n - mp.kept) || ' value(s) had no match and were dropped' END AS reason
      FROM (SELECT record_id, jsonb_agg(value::text ORDER BY ordinal) AS before, count(*) AS n
            FROM record_multi WHERE field_id = ${fid} GROUP BY record_id) agg
      LEFT JOIN (
        SELECT record_id, jsonb_agg(m::text ORDER BY ord) AS after, count(*) AS kept
        FROM (SELECT DISTINCT ON (rm.record_id, ${m}) rm.record_id, rm.ordinal AS ord, ${m} AS m
              FROM record_multi rm WHERE rm.field_id = ${fid} ORDER BY rm.record_id, ${m}, rm.ordinal) s
        WHERE m IS NOT NULL GROUP BY record_id) mp ON mp.record_id = agg.record_id`;
  }

  const restore = req.restoreFrom ? sql`SELECT record_id, before FROM (${restoreHistory(from, req.restoreFrom.id)}) h WHERE NOT edited` : sql`SELECT NULL::uuid AS record_id, NULL::jsonb AS before WHERE false`;
  const query = sql`
    SELECT t.id AS record_id, t.board_id, t.number AS num, t.version,
           b.before,
           CASE WHEN rs.record_id IS NOT NULL THEN rs.before ELSE b.after END AS after,
           CASE WHEN rs.record_id IS NOT NULL THEN 'restored' ELSE b.status END AS status,
           CASE WHEN rs.record_id IS NOT NULL THEN NULL ELSE b.reason END AS reason
    FROM ${table} t
    LEFT JOIN (${base}) b ON b.record_id = t.id
    LEFT JOIN (${restore}) rs ON rs.record_id = t.id
    WHERE b.record_id IS NOT NULL OR rs.record_id IS NOT NULL`;
  return { shape, from, to, table, rule, query };
}

async function laterEdits(tx: Tx, field: FieldDef, conversionId: Id): Promise<number> {
  const r = await one<{ n: string }>(tx, sql`
    SELECT count(*)::text AS n FROM (${restoreHistory(field, conversionId)}) h WHERE converted AND edited`);
  return Number(r?.n ?? 0);
}

async function summarise(tx: Tx, defs: ObjectTypeDef, p: Plan, source: SQL, req: ConversionRequest): Promise<ConversionReport> {
  const counts = await rows<{ status: string; changed: boolean; n: string }>(tx, sql`
    SELECT status, (before IS DISTINCT FROM after) AS changed, count(*)::text AS n FROM ${source} q GROUP BY 1, 2`);
  // Values leave the server only from records the viewers can read, and never when a field rule hides the
  // field from one of them: then counts only.
  const readable = req.viewers?.some((v) => v.rules.hidden.has(p.from.id)) ? sql`false` : viewersCanRead(defs, req.viewers) ?? sql`true`;
  const ex = await rows<Record<string, unknown>>(tx, sql`
    SELECT record_id, num::text AS num, before, after, status, reason FROM (
      SELECT q.*, row_number() OVER (PARTITION BY q.status ORDER BY q.num) AS rn FROM ${source} q
      JOIN ${p.table} vt ON vt.id = q.record_id
      WHERE (q.status <> 'ok' OR q.before IS DISTINCT FROM q.after) AND ${readable}) x
    WHERE rn <= ${EXAMPLES} ORDER BY status, num`);
  let uniqueCollisions: string[] = [];
  let uniqueCollisionCount = 0;
  if (p.from.isUnique && p.shape === "column") {
    const dup = await rows<{ v: string; shown: boolean }>(tx, sql`
      SELECT lower(q.after #>> '{}') AS v, bool_and(${readable}) AS shown
      FROM ${source} q JOIN ${p.table} vt ON vt.id = q.record_id WHERE q.after IS NOT NULL
      GROUP BY 1 HAVING count(*) > 1 ORDER BY 1`);
    uniqueCollisionCount = dup.length;
    uniqueCollisions = dup.filter((d) => d.shown).slice(0, EXAMPLES).map((d) => d.v);
  }
  const n = (pred: (c: { status: string; changed: boolean }) => boolean) =>
    counts.filter(pred).reduce((s, c) => s + Number(c.n), 0);
  const example = (status: string) => ex.filter((e) => e.status === status).map((e) => ({
    recordId: e.record_id as Id, displayId: `${defs.numberPrefix}-${e.num as string}`,
    before: e.before ?? null, after: e.after ?? null, reason: (e.reason as string | null) ?? null,
  }));
  const records = n(() => true);
  const kept = req.restoreFrom ? await laterEdits(tx, p.from, req.restoreFrom.id) : 0;
  const blocking = estimateBlockingMs(records);
  return {
    field: p.from.key, objectType: defs.key, from: p.from.type, to: p.to.type, records,
    converted: n((c) => c.status === "ok" && c.changed), unchanged: n((c) => c.status === "ok" && !c.changed),
    lossy: n((c) => c.status === "lossy"), failed: n((c) => c.status === "failed"), restored: n((c) => c.status === "restored"),
    keptLaterEdits: kept,
    examples: { converted: example("ok"), lossy: example("lossy"), failed: example("failed"), restored: example("restored") },
    uniqueCollisionCount, uniqueCollisions, expectedBlockingMs: blocking, requiresMaintenanceWindow: blocking > CONVERSION_BUDGET.activationMs,
  };
}

export async function dryRunConversion(tx: Tx, defs: ObjectTypeDef, req: ConversionRequest): Promise<ConversionReport> {
  const p = plan(defs, req, await timezoneOf(tx, defs.workspaceId));
  return summarise(tx, defs, p, sql`(${p.query})`, req);
}

/** A default that fails the rule becomes none. */
async function convertDefault(tx: Tx, p: Plan, timezone: string): Promise<unknown> {
  const d = p.from.defaultValue;
  if (d === null || d === undefined) return null;
  if (p.shape === "column") {
    if (!inMatrix(p.from.type, p.to.type)) return null;
    const spec = columnSpec(p.from.type)!;
    const c = sql`${lit(String(d))}::${sql.raw(spec.sqlType)}`;
    const n = spec.norm ? lit(normaliseForIndex(String(d))) : null;
    const rule = columnRule(p.from, p.to, { c, n, timezone });
    return (await one<{ v: unknown }>(tx, sql`SELECT ${storedJson(p.to.type, rule.value)} AS v`))?.v ?? null;
  }
  const map = p.from.type === "person" || p.from.type === "people" ? null : choiceMap(p.from, p.to);
  const m = (id: unknown) => (typeof id !== "string" ? null : map ? map[id] ?? null : id);
  if (p.shape === "to_multi") { const v = m(d); return v ? [v] : null; }
  if (p.shape === "from_multi") return Array.isArray(d) && d.length ? m(d[0]) : null;
  if (Array.isArray(d)) { const v = [...new Set(d.map(m).filter((x): x is string => !!x))]; return v.length ? v : null; }
  return null;
}

export interface ConversionContext {
  workspaceId: Id;
  /** The System principal: conversion events are written as it, channel internal. */
  systemId: Id;
  startedBy: Id;
  proposal?: { id: Id; version: number } | null;
  /**
   * Called with the impact measured under the gate, before anything is rewritten; throwing refuses the
   * conversion with nothing changed.
   */
  check?: (report: ConversionReport) => void;
}

/** The caller must hold the workspace config lock and this type's exclusive gate. */
export async function runConversion(tx: Tx, ctx: ConversionContext, defs: ObjectTypeDef, req: ConversionRequest): Promise<{ conversionId: Id; report: ConversionReport; durationMs: number }> {
  const t0 = performance.now();
  const steps: Record<string, number> = {};
  let last = t0;
  const step = (name: string) => { const now = performance.now(); steps[name] = Math.round(now - last); last = now; };
  const timezone = await timezoneOf(tx, defs.workspaceId);
  const p = plan(defs, req, timezone);
  const conversionId = newId();
  const table = p.table;
  const col = p.from.columnName;
  const cid = lit(conversionId);
  const stg = sql`(SELECT * FROM field_conversion_change WHERE conversion_id = ${cid}::uuid)`;

  // 1. Every affected record, and for each one whose stored value changes a reserved history event id.
  // The sequence is resolved once: pg_get_serial_sequence per row cost 5.7 s at 200k.
  const seq = (await one<{ s: string }>(tx, sql`SELECT pg_get_serial_sequence('record_event', 'id') AS s`))!.s;
  await tx.execute(sql`
    INSERT INTO field_conversion_change (conversion_id, record_id, board_id, num, before, after, status, reason, event_id, record_version)
    SELECT ${cid}::uuid, q.record_id, q.board_id, q.num, q.before, q.after, q.status, q.reason,
           CASE WHEN q.before IS DISTINCT FROM q.after THEN nextval(${lit(seq)}::regclass) END,
           CASE WHEN q.before IS DISTINCT FROM q.after THEN q.version + 1 END
    FROM (${p.query}) q`);
  await tx.execute(sql`ANALYZE field_conversion_change`);
  step("stage");
  const report = await summarise(tx, defs, p, stg, req);
  step("report");
  ctx.check?.(report);
  if (req.restoreFrom && !inMatrix(p.from.type, p.to.type) && report.failed > 0) {
    throw new DomainError("conversion_failed",
      `${report.failed} value(s) of ${p.from.name} were edited after the conversion and have no rule back to ${p.to.type}; convert them by hand first.`,
      { field: p.from.key, failed: report.failed });
  }
  const changed = sql`c.event_id IS NOT NULL`;
  let newCol: string | null = col;

  // 2. The values.
  if (p.shape === "column") {
    const c = ident(col!);
    const fromNorm = !!columnSpec(p.from.type)?.norm;
    const toNorm = !!columnSpec(p.to.type)?.norm;
    const bareRule = inMatrix(p.from.type, p.to.type)
      ? columnRule(p.from, p.to, { c, n: fromNorm ? ident(normColumnOf(col!)) : null, timezone })
      : nullRule(p.to);
    await dropFieldIndexes(tx, col!);
    if (!fromNorm && toNorm) await addNormColumn(tx, defs.tableName, col!);
    const valueChanged = sql`(${c} IS NOT NULL AND ${storedJson(p.from.type, c)} IS DISTINCT FROM ${storedJson(p.to.type, bareRule.value)})`;
    await alterFieldColumnType(tx, defs.tableName, col!, columnSpec(p.to.type)!.sqlType, bareRule.value, {
      normUsing: toNorm && !fromNorm ? (bareRule.norm ?? sql`NULL::text`) : toNorm && bareRule.norm ? bareRule.norm : undefined,
      bumpVersionWhen: valueChanged,
    });
    step("rewrite");
    // After the rewrite: text → select reads the old normalised column in its USING.
    if (fromNorm && !toNorm) await dropNormColumn(tx, defs.tableName, col!);
    if (report.restored) {
      await tx.execute(sql`
        WITH r AS (
          UPDATE ${table} t SET ${c} = ${fromStoredJson(p.to.type, sql`c.after`)}, version = t.version + 1
          FROM ${stg} c WHERE c.record_id = t.id AND c.status = 'restored'
            AND c.after IS DISTINCT FROM ${storedJson(p.to.type, sql`t.${c}`)}
          RETURNING t.id, t.version)
        UPDATE field_conversion_change s SET record_version = r.version FROM r
        WHERE s.conversion_id = ${cid}::uuid AND s.record_id = r.id`);
    }
    // Where SQL can't reproduce normalise() exactly.
    if (toNorm && (bareRule.normInJs || report.restored)) await renormalise(tx, defs.tableName, col!, conversionId);
    step("restore_normalise");
    await createIndexesOrExplain(tx, defs, p, col!, req.viewers);
    step("index");
  } else if (p.shape === "to_multi") {
    await tx.execute(sql`
      INSERT INTO record_multi (record_id, field_id, ordinal, value)
      SELECT c.record_id, ${p.from.id}, e.ord - 1, e.v::uuid
      FROM ${stg} c CROSS JOIN LATERAL jsonb_array_elements_text(c.after) WITH ORDINALITY e(v, ord)
      WHERE jsonb_typeof(c.after) = 'array'`);
    await tx.execute(sql`UPDATE ${table} t SET version = t.version + 1 FROM ${stg} c WHERE c.record_id = t.id AND ${changed}`);
    await dropFieldColumn(tx, defs.tableName, col!, p.from.type);
    newCol = null;
  } else if (p.shape === "from_multi") {
    newCol = await addFieldColumn(tx, defs.tableName, { id: p.from.id, type: p.to.type, isUnique: false });
    await tx.execute(sql`
      UPDATE ${table} t SET ${ident(newCol!)} = ${fromStoredJson(p.to.type, sql`c.after`)}, version = t.version + 1
      FROM ${stg} c WHERE c.record_id = t.id AND ${changed}`);
    await tx.execute(sql`DELETE FROM record_multi WHERE field_id = ${p.from.id}`);
  } else {
    await tx.execute(sql`DELETE FROM record_multi rm USING ${stg} c WHERE rm.field_id = ${p.from.id} AND rm.record_id = c.record_id AND ${changed}`);
    await tx.execute(sql`
      INSERT INTO record_multi (record_id, field_id, ordinal, value)
      SELECT c.record_id, ${p.from.id}, e.ord - 1, e.v::uuid
      FROM ${stg} c CROSS JOIN LATERAL jsonb_array_elements_text(c.after) WITH ORDINALITY e(v, ord)
      WHERE ${changed} AND jsonb_typeof(c.after) = 'array'`);
    await tx.execute(sql`UPDATE ${table} t SET version = t.version + 1 FROM ${stg} c WHERE c.record_id = t.id AND ${changed}`);
  }
  step("values");

  const defaultValue = await convertDefault(tx, p, timezone);
  await tx.execute(sql`
    UPDATE field SET type = ${p.to.type}, options = ${JSON.stringify(p.to.options)}::jsonb,
      validation = ${p.to.validation ? JSON.stringify(p.to.validation) : null}::jsonb,
      default_value = ${defaultValue === null ? null : JSON.stringify(defaultValue)}::jsonb,
      column_name = ${newCol}, conversion_id = NULL
    WHERE id = ${p.from.id}`);
  await bumpSchemaGeneration(tx, defs.id);
  invalidateTypeDefs(defs.id);
  await reindexSearchField(tx, defs, { id: p.from.id, type: p.to.type, columnName: newCol });
  step("definition");

  // 4. The conversion's own record. Per-record history is expanded into record_event after commit.
  const durationMs = Math.round(performance.now() - t0);
  await tx.execute(sql`
    INSERT INTO field_conversion (id, workspace_id, field_id, object_type_id, from_type, to_type, from_options, to_options,
      proposal_id, proposal_version, restored_from, records, converted, lossy, failed, restored, config_revision, report, duration_ms, started_by)
    SELECT ${conversionId}, ${ctx.workspaceId}, ${p.from.id}, ${defs.id}, ${p.from.type}, ${p.to.type},
      ${JSON.stringify(p.from.options)}::jsonb, ${JSON.stringify(p.to.options)}::jsonb,
      ${ctx.proposal?.id ?? null}::uuid, ${ctx.proposal?.version ?? null}::int, ${req.restoreFrom?.id ?? null}::uuid,
      ${report.records}, ${report.converted}, ${report.lossy}, ${report.failed}, ${report.restored}, w.config_revision,
      ${JSON.stringify({ examples: report.examples, unchanged: report.unchanged, keptLaterEdits: report.keptLaterEdits, stepsMs: steps })}::jsonb,
      ${durationMs}, ${ctx.startedBy}
    FROM workspace w WHERE w.id = ${ctx.workspaceId}`);
  // Unchanged rows carry no history: only the outbox is left.
  await tx.execute(sql`DELETE FROM field_conversion_change WHERE conversion_id = ${conversionId} AND event_id IS NULL`);
  return { conversionId, report, durationMs };
}

/**
 * In batches of their own transactions, never under a type gate. Event ids were reserved by the
 * conversion, so history order is exact however late this runs. Safe to call concurrently and repeatedly.
 * Whatever READS conversion history (rollback) calls it first; `wait` joins a batch another caller is
 * expanding instead of skipping it.
 */
export async function expandConversionHistory(opts: { batch?: number; wait?: boolean } = {}): Promise<number> {
  const BATCH = opts.batch ?? 5_000;
  let total = 0;
  for (;;) {
    const n = await withCommandTx(async (tx) => {
      const keys = await rows<{ conversion_id: Id; record_id: Id }>(tx, sql`
        SELECT s.conversion_id, s.record_id FROM field_conversion_change s
        JOIN field_conversion fc ON fc.id = s.conversion_id
        ORDER BY s.conversion_id, s.record_id LIMIT ${BATCH} FOR UPDATE OF s ${opts.wait ? sql`` : sql`SKIP LOCKED`}`);
      if (!keys.length) return 0;
      const batch = sql`(SELECT s.*, fc.workspace_id, fc.field_id, fc.config_revision FROM field_conversion_change s
        JOIN field_conversion fc ON fc.id = s.conversion_id
        JOIN jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) AS k(conversion_id uuid, record_id uuid)
          ON k.conversion_id = s.conversion_id AND k.record_id = s.record_id)`;
      await tx.execute(sql`
        INSERT INTO record_event (id, workspace_id, record_id, board_id, kind, principal_id, principal_kind, channel,
                                  cause, cause_ref, config_revision, record_version)
        OVERRIDING SYSTEM VALUE
        SELECT b.event_id, b.workspace_id, b.record_id, b.board_id, 'converted', sys.id, 'automation', 'internal',
               'conversion', b.conversion_id::text, b.config_revision, b.record_version
        FROM ${batch} b
        CROSS JOIN LATERAL (SELECT id FROM principal WHERE workspace_id = b.workspace_id AND kind = 'automation' ORDER BY created_at LIMIT 1) sys
        WHERE b.event_id IS NOT NULL
        ON CONFLICT (id) DO NOTHING`);
      await tx.execute(sql`
        INSERT INTO record_event_field (event_id, field_id, attr, before, after)
        SELECT b.event_id, b.field_id, NULL, b.before, b.after FROM ${batch} b
        WHERE b.event_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM record_event_field x WHERE x.event_id = b.event_id)`);
      await tx.execute(sql`
        DELETE FROM field_conversion_change s USING jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) AS k(conversion_id uuid, record_id uuid)
        WHERE k.conversion_id = s.conversion_id AND k.record_id = s.record_id`);
      // Written outside the write hooks, with ids older than events already projected, so the portal copy
      // rewrites these records' history.
      const byWs = await rows<{ workspace_id: Id; ids: Id[] }>(tx, sql`
        SELECT fc.workspace_id, array_agg(DISTINCT k.record_id) AS ids
        FROM jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) AS k(conversion_id uuid, record_id uuid)
        JOIN field_conversion fc ON fc.id = k.conversion_id GROUP BY fc.workspace_id`);
      for (const w of byWs) await emitProjection(tx, { kind: "records", workspaceId: w.workspace_id, recordIds: w.ids, cause: "conversion" });
      return keys.length;
    });
    total += n;
    if (!n) return total;
  }
}

async function renormalise(tx: Tx, table: string, col: string, conversionId: Id): Promise<void> {
  const t = ident(table);
  const c = ident(col);
  const n = ident(normColumnOf(col));
  const BATCH = 5_000;
  for (let after: string | null = "00000000-0000-0000-0000-000000000000"; after;) {
    const page: Array<{ id: Id; v: string | null }> = await rows<{ id: Id; v: string | null }>(tx, sql`
      SELECT t.id, t.${c} AS v FROM field_conversion_change x JOIN ${t} t ON t.id = x.record_id
      WHERE x.conversion_id = ${conversionId} AND x.record_id > ${after}::uuid AND (x.event_id IS NOT NULL OR x.status = 'restored')
      ORDER BY x.record_id LIMIT ${BATCH}`);
    if (!page.length) break;
    const payload = page.map((r) => ({ id: r.id, n: r.v === null ? null : normaliseForIndex(r.v) }));
    await tx.execute(sql`
      UPDATE ${t} t SET ${n} = x.n FROM jsonb_to_recordset(${JSON.stringify(payload)}::jsonb) AS x(id uuid, n text)
      WHERE t.id = x.id`);
    after = page.length === BATCH ? page[page.length - 1]!.id : null;
  }
}

/** A unique collision becomes a readable `conversion_failed`, and the transaction rolls back. */
async function createIndexesOrExplain(tx: Tx, defs: ObjectTypeDef, p: Plan, col: string, viewers: AccessScope[] | undefined): Promise<void> {
  try {
    await tx.transaction((sp) => createFieldIndexes(sp, defs.tableName, col, p.to.type, p.from.isUnique));
  } catch (e) {
    if (pgCode(e) !== "23505") throw e;
    const match = columnSpec(p.to.type)!.norm ? normColumnOf(col) : col;
    // The message carries a count only; value samples go in details, and only those every record sharing them
    // is readable by the viewers.
    const readable = viewersCanRead(defs, viewers) ?? sql`true`;
    const dup = await rows<{ v: string; shown: boolean }>(tx, sql`
      SELECT vt.${ident(match)}::text AS v, bool_and(${readable}) AS shown FROM ${ident(defs.tableName)} vt
      WHERE vt.${ident(match)} IS NOT NULL GROUP BY 1 HAVING count(*) > 1 ORDER BY 1`);
    throw new DomainError("conversion_failed",
      `${p.from.name} is unique, and after converting to ${p.to.type}, ${dup.length} value(s) would each be shared by more than one record. Nothing was changed.`,
      { field: p.from.key, collisionCount: dup.length, collisions: dup.filter((d) => d.shown).slice(0, EXAMPLES).map((d) => d.v) });
  }
}

export { fieldType };
