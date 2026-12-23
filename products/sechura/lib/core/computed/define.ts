import { sql } from "drizzle-orm";
import { one, rows, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { bumpSchemaGeneration, ident, takeTypeGateExclusive } from "../ddl/manager";
import { invalidateTypeDefs, loadTypeDefs } from "../defs";
import { DomainError } from "../errors";
import { isComputed } from "../fields/registry";
import type { ComputedResult, FieldDef, FieldOptions, FieldTypeKey, Id, ObjectTypeDef, RollupAgg } from "../types";
import type { Condition } from "../query/ast";
import type { TypeDefsLookup } from "../query/compile";
import { FormulaError, parseFormula, type FType } from "./formula";
import { formulaCurrency, type Money } from "./money";
import { rolesOf } from "../roles";
import { normaliseUnit, unitProblem } from "../fields/units";
import { cycleError, loadGraph, type Graph } from "./graph";
import { invalidateComputed } from "./invalidate";
import { enqueueJob } from "@/lib/jobs/service";

/**
 * Options are resolved to ids when the field is added, and the dependency graph is rebuilt in the same
 * transaction; a cycle rolls the change back.
 */

const invalid = (m: string, d?: Record<string, unknown>) => new DomainError("validation", m, d);
const AGGS: RollupAgg[] = ["count", "sum", "avg", "min", "max", "progress"];

/** Any other number is a plain one. */
export function moneyOfField(f: FieldDef): Money {
  if (f.type === "currency") return { k: "money", code: f.options.currency ?? "GBP" };
  if (isComputed(f) && (f.options.resultType === "currency" || (f.options.resultType === "number" && f.options.currency)))
    return { k: "money", code: f.options.currency ?? "GBP" };
  return ftypeOf(f) === "number" ? { k: "scalar" } : { k: "none" };
}

/** Checked, never inferred. */
function displayOptions(o: Record<string, unknown>): Pick<FieldOptions, "currency" | "unit"> {
  const out: Pick<FieldOptions, "currency" | "unit"> = {};
  if (o.currency !== undefined) {
    if (typeof o.currency !== "string" || !/^[A-Z]{3}$/.test(o.currency)) throw invalid("Currency must be an ISO 4217 code.");
    out.currency = o.currency;
  }
  if (o.unit !== undefined && o.unit !== null) {
    const bad = unitProblem(o.unit);
    if (bad) throw invalid(bad, { field: "unit" });
    out.unit = normaliseUnit(o.unit as NonNullable<FieldOptions["unit"]>);
  }
  if (out.currency && out.unit) throw invalid("A number shows as money or with a unit, not both.");
  return out;
}

/** Display choices only mean something on a number; anything else drops them. */
const forNumber = (resultType: string, d: Pick<FieldOptions, "currency" | "unit">) => (resultType === "number" ? d : {});

/** Undefined: not usable there. */
export function ftypeOf(f: FieldDef): Exclude<FType, "blank"> | undefined {
  if (isComputed(f)) {
    // A suggested person can't be computed with.
    if (f.options.resultType === "label") return "text";
    if (f.options.resultType === "person") return undefined;
    return f.options.resultType === "currency" ? "number" : f.options.resultType;
  }
  switch (f.type) {
    case "text": case "long_text": case "email": case "phone": case "url": case "select": case "status": return "text";
    case "number": case "currency": case "percent": case "duration": case "rating": return "number";
    case "date": return "date";
    case "datetime": return "datetime";
    case "checkbox": return "checkbox";
    default: return undefined;
  }
}

function fieldOf(defs: ObjectTypeDef, ref: unknown): FieldDef | undefined {
  if (typeof ref !== "string") return undefined;
  return defs.fields.find((f) => (f.id === ref || f.key === ref) && !f.archivedAt);
}

export async function resolveComputedOptions(
  tx: Tx, defs: ObjectTypeDef, type: FieldTypeKey, selfKey: string, raw: unknown,
): Promise<FieldOptions> {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (typeof o !== "object" || Array.isArray(o)) throw invalid("Field options must be an object.");
  const decimals = o.decimals;
  if (decimals !== undefined && (!Number.isInteger(decimals) || (decimals as number) < 0 || (decimals as number) > 10)) throw invalid("Decimals must be 0–10.");
  const common: FieldOptions = decimals !== undefined ? { decimals: decimals as number } : {};

  if (type === "formula") {
    try {
      const p = parseFormula(o.formula, (key) => {
        if (key === selfKey) throw cycleError();
        if (key === "title") return { id: "title", type: "text" };
        if (key === "number") return { id: "number", type: "number" };
        const f = fieldOf(defs, key);
        const t = f && ftypeOf(f);
        return f && t ? { id: f.id, type: t } : undefined;
      });
      // A number worked out from money in one currency shows as that money, unless given its own display.
      const shown = displayOptions(o);
      const money = p.resultType === "number" && !shown.currency && !shown.unit
        ? formulaCurrency(p.expr, (id) => (id === "number" ? { k: "scalar" } : id === "title" ? { k: "none" } : moneyOfField(defs.fields.find((f) => f.id === id)!)))
        : null;
      return { ...common, formula: (o.formula as string).trim(), expr: p.expr, resultType: p.resultType,
        ...forNumber(p.resultType, money ? { currency: money } : shown) };
    } catch (e) {
      if (e instanceof FormulaError) throw invalid(`Formula: ${e.message}`, { field: "formula" });
      throw e;
    }
  }

  let srcDefs: ObjectTypeDef;
  let via: Id | "children" | "self";
  let childType: Id | undefined;
  let single = false;
  if (type === "rollup" && o.via === "self") {
    via = "self";
    if (o.sourceField !== "$time") throw invalid("A rollup over the record itself sums its time entries: use sourceField \"$time\".");
    if (o.agg !== "sum") throw invalid("Hours logged is a sum.");
    return { ...common, via, sourceField: "$time", agg: "sum", resultType: "number", ...displayOptions(o) };
  } else if (type === "rollup" && o.via === "children") {
    via = "children";
    const c = await typeByRef(tx, defs.workspaceId, o.childType);
    if (!c) throw invalid("A rollup over sub-records needs their object type.", { field: "childType" });
    if (!c.allowedParentTypeIds.includes(defs.id)) throw invalid(`A ${c.name} can't be a sub-record of a ${defs.name}.`, { field: "childType" });
    srcDefs = c;
    childType = c.id;
  } else {
    const v = fieldOf(defs, o.via);
    if (!v || v.type !== "link") throw invalid(`A ${type} reads across a link field of ${defs.name}.`, { field: "via" });
    via = v.id;
    single = !v.options.inverseOf && v.options.many === false;
    if (v.options.targetBoardIds) {
      const t = await typeByRef(tx, defs.workspaceId, o.sourceType);
      if (!t || t.archivedAt || !await one(tx, sql`
        SELECT 1 FROM board WHERE workspace_id = ${defs.workspaceId} AND archived_at IS NULL
          AND object_type_id = ${t.id} AND id = ANY(ARRAY[${sql.join(v.options.targetBoardIds.map((id) => sql`${id}`), sql`, `)}]::uuid[])`))
        throw invalid("Choose the record type to read from the selected boards.", { field: "sourceType" });
      common.sourceType = t.id;
      srcDefs = t;
    } else {
      if (!v.options.targetObjectTypeId || o.sourceType !== undefined)
        throw invalid("A link to a single record type already specifies which records to read.", { field: "sourceType" });
      srcDefs = await loadTypeDefs(tx, v.options.targetObjectTypeId);
    }
  }

  // Progress reads a status of the sources, their type's main one unless another is named.
  const sfRaw = o.agg === "progress" && (o.sourceField === undefined || o.sourceField === null) && type === "rollup"
    ? rolesOf(srcDefs).status?.id ?? null : o.sourceField ?? null;
  let sourceField: Id | "title" | "$time" | null = null;
  let st: Exclude<FType, "blank"> | undefined;
  if (sfRaw === "title") { sourceField = "title"; st = "text"; }
  else if (sfRaw === "$time") {
    if (type !== "rollup") throw invalid("Only a rollup can sum time entries.");
    sourceField = "$time"; st = "number";
  } else if (sfRaw !== null) {
    const f = fieldOf(srcDefs, sfRaw);
    st = f && ftypeOf(f);
    if (!f || !st) throw invalid(`"${String(sfRaw)}" isn't a field of ${srcDefs.name} that can be read here.`, { field: "sourceField" });
    sourceField = f.id;
  }

  // Money keeps its currency: these are integer minor units.
  const srcF = sourceField && sourceField !== "title" && sourceField !== "$time" ? srcDefs.fields.find((f) => f.id === sourceField) : undefined;
  const money = srcF && (srcF.type === "currency" || (isComputed(srcF) && srcF.options.resultType === "currency"))
    ? { resultType: "currency" as const, currency: srcF.options.currency ?? "GBP" } : null;

  let resultType: ComputedResult;
  if (type === "lookup") {
    if (!sourceField) throw invalid("A lookup needs the field to read.", { field: "sourceField" });
    if (single && money) return { ...common, via, sourceField, ...money };
    resultType = single ? st! : "text";
    return { ...common, via, sourceField, resultType, ...forNumber(resultType, ownOr(o, srcF)) };
  }
  const agg = o.agg as RollupAgg;
  if (!AGGS.includes(agg)) throw invalid(`A rollup's aggregate is ${AGGS.join(", ")}.`, { field: "agg" });
  if (agg === "progress") {
    // 0 to 100, the cancelled ones left out.
    if (!srcF || srcF.type !== "status") throw invalid(`Progress reads a status field of ${srcDefs.name}.`, { field: "sourceField" });
    return { ...common, via, ...(childType ? { childType } : {}), sourceField, agg, resultType: "number" };
  }
  if (agg !== "count" && !sourceField) throw invalid(`A ${agg} needs the field to read.`, { field: "sourceField" });
  if ((agg === "sum" || agg === "avg") && st !== "number") throw invalid(`A ${agg} reads a number field.`, { field: "sourceField" });
  if ((agg === "min" || agg === "max") && st !== "number" && st !== "date" && st !== "datetime") throw invalid(`A ${agg} reads a number or date field.`, { field: "sourceField" });
  if (money && agg !== "count") return { ...common, via, ...(childType ? { childType } : {}), sourceField, agg, ...money };
  resultType = agg === "min" || agg === "max" ? st! : "number";
  return { ...common, via, ...(childType ? { childType } : {}), sourceField, agg, resultType,
    ...forNumber(resultType, agg === "count" ? displayOptions(o) : ownOr(o, srcF)) };
}

/** The money or unit `src` is shown with. A count is a count, whatever it counts. */
function inherited(src: FieldDef | undefined): Pick<FieldOptions, "currency" | "unit"> {
  if (!src) return {};
  if (isComputed(src) && src.options.resultType === "number" && src.options.currency) return { currency: src.options.currency };
  if (src.options.unit && (src.type === "number" || (isComputed(src) && src.options.resultType === "number"))) return { unit: src.options.unit };
  return {};
}

function ownOr(o: Record<string, unknown>, src: FieldDef | undefined): Pick<FieldOptions, "currency" | "unit"> {
  const own = displayOptions(o);
  return own.currency || own.unit ? own : inherited(src);
}

async function typeByRef(tx: Tx, workspaceId: Id, ref: unknown): Promise<ObjectTypeDef | undefined> {
  if (typeof ref !== "string") return undefined;
  const t = await one<{ id: Id }>(tx, isUuid(ref)
    ? sql`SELECT id FROM object_type WHERE workspace_id = ${workspaceId} AND id = ${ref}`
    : sql`SELECT id FROM object_type WHERE workspace_id = ${workspaceId} AND key = ${ref}`);
  return t ? loadTypeDefs(tx, t.id) : undefined;
}

/**
 * Formulas read select and status values as their LABELS, so relabelling recalculates every reader, in the
 * same transaction.
 */
export async function invalidateLabelReaders(tx: Tx, workspaceId: Id, fieldId: Id): Promise<void> {
  const g = await loadGraph(tx, workspaceId);
  for (const n of g.nodes.values()) {
    if (!n.inputs.some((i) => i.input === fieldId)) continue;
    await dirtyWholeField(tx, g, await loadTypeDefs(tx, n.typeId), n.fieldId);
  }
}

/**
 * Takes the EXCLUSIVE gate of each type it reads, after the holder's, in id order. That drains every write
 * that would miss the new field's invalidation; the backfill then reads their committed values, and later
 * writes see the new graph. Formulas read only their own record: the holder's gate is enough.
 */
export async function takeSourceGates(tx: Tx, defs: ObjectTypeDef, o: FieldOptions): Promise<void> {
  const types = new Set<Id>();
  if (o.via === "children") { if (o.childType) types.add(o.childType); }
  else if (o.via && o.via !== "self") {
    const t = o.sourceType ?? defs.fields.find((f) => f.id === o.via)?.options.targetObjectTypeId;
    if (t) types.add(t);
  }
  types.delete(defs.id);
  for (const t of [...types].sort()) await takeTypeGateExclusive(tx, t);
}

/**
 * Dirties the whole closure at once: a dependant is unsettled from the moment its input's definition
 * changes, not from when the new value first publishes.
 */
export async function activateComputedField(tx: Tx, defs: ObjectTypeDef, fieldId: Id): Promise<void> {
  await dirtyWholeField(tx, await loadGraph(tx, defs.workspaceId), defs, fieldId);
}

async function dirtyWholeField(tx: Tx, g: Graph, defs: ObjectTypeDef, fieldId: Id): Promise<void> {
  const ids = await rows<{ id: Id }>(tx, sql`
    INSERT INTO computed_dirty (record_id, field_id, workspace_id, pending_since, latest)
    SELECT r.id, ${fieldId}::uuid, ${defs.workspaceId}::uuid, e.v, e.v
    FROM ${ident(defs.tableName)} r CROSS JOIN (SELECT nextval('computed_epoch') AS v) e
    ORDER BY r.id
    ON CONFLICT (record_id, field_id) DO UPDATE SET latest = nextval('computed_epoch')
    RETURNING record_id AS id`);
  if (ids.length) await invalidateComputed(tx, defs.workspaceId, [{ typeId: defs.id, recordIds: ids.map((r) => r.id), inputs: [fieldId], dirtied: true }], { graph: g });
  await enqueueJob(tx, "compute.recalc", { workspaceId: defs.workspaceId, sweep: true }, { queue: "compute" });
}

/**
 * After an edit narrowed what fields read, each keeps the types it no longer reads as `priorSourceTypes`:
 * stored values may still come from them until recalculated, and the operand check must cover them. Never
 * shrinks. `before` is the graph as it was.
 */
export async function keepPriorSourceTypes(tx: Tx, workspaceId: Id, before: Graph): Promise<void> {
  const after = await loadGraph(tx, workspaceId, { fresh: true });
  for (const n of after.nodes.values()) {
    const old = before.nodes.get(n.fieldId);
    const gone = old?.sourceTypes.filter((t) => !n.sourceTypes.includes(t)) ?? [];
    if (!gone.length) continue;
    const prior = [...new Set([...(n.options.priorSourceTypes ?? []), ...gone])].sort();
    await tx.execute(sql`UPDATE field SET options = options || ${JSON.stringify({ priorSourceTypes: prior })}::jsonb WHERE id = ${n.fieldId}`);
    await bumpSchemaGeneration(tx, n.typeId);
    invalidateTypeDefs(n.typeId);
  }
}

/**
 * An entry rule may read the record's own calculated fields but not a linked record's: neither per-record
 * visibility nor settle can be checked there.
 */
export function entryRuleComputedReads(rule: Condition, defs: ObjectTypeDef, lookup: TypeDefsLookup): { fields: FieldDef[]; linked: boolean } {
  const fields = new Map<Id, FieldDef>();
  let linked = false;
  const walk = (c: Condition, d: ObjectTypeDef, inLinked: boolean): void => {
    if ("all" in c) return c.all.forEach((x) => walk(x, d, inLinked));
    if ("any" in c) return c.any.forEach((x) => walk(x, d, inLinked));
    if ("not" in c) return walk(c.not, d, inLinked);
    if ("event" in c) return;
    if ("linked" in c) {
      if (!("where" in c.linked)) return;
      const f = d.fields.find((x) => x.key === c.linked.field);
      const target = f?.options.targetObjectTypeId ? lookup(f.options.targetObjectTypeId) : undefined;
      if (target) walk(c.linked.where, target, true);
      return;
    }
    const f = "field" in c.left ? d.fields.find((x) => x.key === (c.left as { field: string }).field) : undefined;
    if (!f || !isComputed(f)) return;
    if (inLinked) linked = true;
    else fields.set(f.id, f);
  };
  walk(rule, defs, false);
  return { fields: [...fields.values()], linked };
}

/** Refuses an entry rule that reads a calculated field of a linked record (see `entryRuleComputedReads`). */
export function assertEntryRuleReadsOwnComputed(rule: Condition, defs: ObjectTypeDef, lookup: TypeDefsLookup): void {
  if (entryRuleComputedReads(rule, defs, lookup).linked)
    throw invalid("An entry rule can use this record's calculated fields, but not a linked record's.", { reason: "linked_calculated" });
}

/** Refuses to remove, archive or convert a field that a live computed field reads. */
export async function assertNoComputedReaders(tx: Tx, workspaceId: Id, field: Pick<FieldDef, "id" | "name">, action: string): Promise<void> {
  // This runs inside a config change, before its own field edit: a cached build would be stored under the
  // key the committed change will carry, and served afterwards without that edit.
  const g = await loadGraph(tx, workspaceId, { fresh: true });
  const readers: Id[] = [];
  for (const n of g.nodes.values()) {
    if (n.fieldId === field.id) continue;
    if (n.options.via === field.id || n.inputs.some((i) => i.input === field.id)) readers.push(n.fieldId);
  }
  if (!readers.length) return;
  const names = await one<{ names: string }>(tx, sql`
    SELECT string_agg(name, ', ' ORDER BY name) AS names FROM field WHERE id = ANY(ARRAY[${sql.join(readers.map((r) => sql`${r}`), sql`, `)}]::uuid[])`);
  throw invalid(`${field.name} can't be ${action}: ${names?.names ?? "a computed field"} read${readers.length === 1 ? "s" : ""} it. Remove ${readers.length === 1 ? "that" : "those"} first.`, { readers });
}
