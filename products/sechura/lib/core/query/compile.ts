import { is, sql, SQL } from "drizzle-orm";
import { selectedTargets } from "../records/link-targets";
import { recordReadPredicate } from "@/lib/access/predicate";
import type { AccessScope } from "@/lib/access/boards";
import { isUuid } from "@/lib/ids";
import { ident, normColumnOf } from "../ddl/manager";
import { DomainError } from "../errors";
import { fieldType, isComputed, specFor, type ValueKind } from "../fields/registry";
import { visibleValueSql } from "../computed/sources";
import { normalise } from "../normalise";
import { MAX_JSON_NESTING, nestingWithin } from "../nesting";
import { isStorableDate, isStorableInstant, isStorableText } from "../storable";
import { unreviewedAiMark } from "@/lib/ai/step/mark-sql";
import type { FieldDef, Id, ObjectTypeDef } from "../types";
import type { Attr, Condition, ConditionContext, Operand, SortSpec, Value } from "./ast";

/**
 * One AST, compiled to a boolean SQL expression over an alias. Semantics are normative:
 * - every leaf compiles to a NEVER-NULL boolean, so `not` is exact two-valued logic: missing makes every
 * comparison false, `neq` false, `not(eq)` true;
 * - `not_contains` is NOT `contains` (true on missing / empty), compiled as NOT EXISTS for multi-valued
 * fields, never EXISTS(≠);
 * - link operators and `linked` see only targets the evaluating principal can READ and that are not
 * archived, so a condition can never probe a private record;
 * - `linked … all` over no readable links is true, `any` is false.
 */

export interface EvalEnv {
  me: Id;
  myTeams: Id[];
  today: string; // YYYY-MM-DD in the workspace timezone
  now: Date;
  timezone: string;
}

export type TypeDefsLookup = (objectTypeId: Id) => ObjectTypeDef | undefined;

export interface CompileContext {
  defs: ObjectTypeDef;
  scope: AccessScope;
  env: EvalEnv;
  lookup: TypeDefsLookup;
  context?: ConditionContext;
  /** Its graph node's source types, for the operand check. */
  computedSources?: (fieldId: Id) => Id[] | undefined;
  /** Stage entry rules compile as the System actor but read computed values as the mover sees them. */
  computedScope?: AccessScope;
  /**
   * ANDed into a WHERE, where NULL and false are the same: leaves may stay bare comparisons, which an index
   * can answer (COALESCE hides the column from it). Never under a `not`.
   */
  where?: boolean;
}

const invalid = (message: string) => new DomainError("validation", message);
export const MAX_DEPTH = 5;

type Kind = ValueKind;
export interface OperandInfo { kind: Kind; field?: FieldDef; attr?: Attr; expr: (alias: string) => SQL }

const ATTR_KIND: Record<Attr, Kind> = {
  title: "text", number: "integer", board: "ref", created_at: "datetime", updated_at: "datetime",
  created_by: "ref", updated_by: "ref", parent: "ref", archived: "bool", client_account: "ref",
};

function col(alias: string, name: string): SQL {
  return sql`${sql.identifier(alias)}.${ident(name)}`;
}

/**
 * NULL when the evaluating principal can't read the parent, so `parent eq <id>` can't confirm it. A parent
 * of a type this one may not sit under reads as NULL (fail closed).
 */
function readableParentExpr(cc: CompileContext, alias: string): SQL {
  const RI = sql.identifier(nextAlias("q_ri"));
  const checks: SQL[] = [];
  for (const pid of cc.defs.allowedParentTypeIds) {
    const pd = cc.lookup(pid);
    if (!pd) continue;
    const p = nextAlias("q_p");
    const P = sql.identifier(p);
    checks.push(sql`EXISTS (SELECT 1 FROM ${ident(pd.tableName)} ${P} WHERE ${P}.id = ${RI}.parent_id AND ${recordReadPredicate(cc.scope, pd, p)})`);
  }
  if (!checks.length) return sql`NULL::uuid`;
  return sql`(SELECT ${RI}.parent_id FROM record_index ${RI} WHERE ${RI}.id = ${sql.identifier(alias)}.id AND (${sql.join(checks, sql` OR `)}))`;
}

/**
 * A field hidden from `cc`'s reader is refused exactly like one that doesn't exist, so filtering, sorting
 * or grouping can't probe it. Access predicates (`context: "access"`) may read any of the record's own
 * fields, but not the parent. `cc` is required for the `parent` attribute.
 */
export function resolveOperand(defs: ObjectTypeDef, operand: Operand, cc?: CompileContext): OperandInfo {
  // A stored or posted condition may carry anything here: refuse, never throw a TypeError.
  if (!operand || typeof operand !== "object") throw invalid("A condition needs a field or an attribute.");
  if ("attr" in operand) {
    const attr = operand.attr;
    if (!(attr in ATTR_KIND)) throw invalid(`"${String(attr)}" isn't a record attribute.`);
    if (attr === "parent" && cc?.context === "access") throw invalid("Access rules can't look at the parent record.");
    const expr = (alias: string): SQL => {
      const a = sql.identifier(alias);
      switch (attr) {
        case "title": return sql`${a}.title_norm`;
        case "number": return sql`${a}.number`;
        case "board": return sql`${a}.board_id`;
        case "created_at": return sql`${a}.created_at`;
        case "updated_at": return sql`${a}.updated_at`;
        case "created_by": return sql`${a}.created_by`;
        case "updated_by": return sql`${a}.updated_by`;
        case "parent":
          if (!cc) throw new Error("the parent attribute compiles only with a CompileContext");
          return readableParentExpr(cc, alias);
        case "archived": return sql`(${a}.archived_at IS NOT NULL)`;
        case "client_account": return sql`${a}.client_account_id`;
      }
    };
    return { kind: ATTR_KIND[attr], attr, expr };
  }
  if (!operand || typeof operand.field !== "string") throw invalid("A condition needs a field or an attribute.");
  const f = defs.fields.find((x) => x.key === operand.field && !x.archivedAt);
  if (!f || (cc && cc.context !== "access" && cc.scope.rules.hidden.has(f.id))) throw invalid(`"${operand.field}" isn't a field of ${defs.name}.`);
  const spec = specFor(f);
  if (spec.storage === "none") throw invalid(`${f.name} holds no value.`);
  const kind = spec.kind;
  return {
    kind, field: f,
    expr: (alias) => {
      if (!f.columnName) throw invalid(`${f.name} can't be compared directly.`);
      const e = kind === "text" ? col(alias, normColumnOf(f.columnName))
        : kind === "daterange" ? sql`lower(${col(alias, f.columnName)})`
        : col(alias, f.columnName);
      return isComputed(f) ? computedOperand(cc, f, alias, e) : e;
    },
  };
}

/**
 * NULL where the evaluating principal may not see the value, so a filter, sort or group can't probe it.
 * Without a context it can't compile at all: fail closed.
 */
function computedOperand(cc: CompileContext | undefined, f: FieldDef, alias: string, e: SQL): SQL {
  const types = cc?.computedSources?.(f.id);
  if (!cc || !types) throw invalid(`${f.name} can't be used here.`);
  if (cc.context === "access") throw invalid("Access rules can't look at calculated fields.");
  return visibleValueSql(cc.computedScope ?? cc.scope, cc.lookup, f, types, alias, e);
}

/** Not its match column. Masked for the reader. For grouping. */
export function computedValueExpr(cc: CompileContext, f: FieldDef, alias: string): SQL {
  return computedOperand(cc, f, alias, col(alias, f.columnName!));
}

export const isBinding = (v: unknown): v is { binding: string } =>
  typeof v === "object" && v !== null && "binding" in v;

/** The yes/no rule evaluator uses it too. */
export function resolveScalar(defs: ObjectTypeDef, info: OperandInfo, v: Value, cc: CompileContext | null, allowTeams = false): unknown {
  const f = info.field;
  if (isBinding(v)) {
    if (v.binding === "me") {
      if (info.kind === "ref" && (f?.type === "person" || f?.type === "changed_by" || info.attr === "created_by" || info.attr === "updated_by")) return cc ? cc.env.me : v;
      if (info.kind === "multi" && (f?.type === "people" || f?.type === "vote")) return cc ? cc.env.me : v;
    }
    if (v.binding === "my_teams" && allowTeams && f?.type === "team") return cc ? cc.env.myTeams : v;
    if (v.binding === "today" && (info.kind === "date" || info.kind === "daterange")) return cc ? cc.env.today : v;
    if (v.binding === "now" && info.kind === "datetime") return cc ? cc.env.now.toISOString() : v;
    throw invalid(`"${v.binding}" can't be used with ${f?.name ?? info.attr}.`);
  }
  const what = f?.name ?? info.attr;
  switch (info.kind) {
    case "text":
      if (typeof v !== "string") throw invalid(`${what} compares with text.`);
      if (!isStorableText(v)) throw invalid(`${what} can't be compared with a character that can't be stored.`);
      return v;
    case "number": case "integer":
      if (typeof v !== "number" || !Number.isFinite(v)) throw invalid(`${what} compares with a number.`);
      return v;
    case "bool":
      if (typeof v !== "boolean") throw invalid(`${what} compares with true or false.`);
      return v;
    case "date": case "daterange":
      if (typeof v !== "string" || !isStorableDate(v)) throw invalid(`${what} compares with a date (YYYY-MM-DD).`);
      return v;
    case "datetime": {
      const d = typeof v === "string" ? new Date(v) : null;
      if (!d || Number.isNaN(d.getTime()) || !isStorableInstant(d)) throw invalid(`${what} compares with a date and time.`);
      return d.toISOString();
    }
    case "ref": case "multi": {
      if (f && (f.type === "status" || f.type === "select" || f.type === "multi_select" || f.type === "tags")) {
        const parsed = fieldType(f.type === "multi_select" || f.type === "tags" ? "select" : f.type)
          .parse(v, f, { stages: f.type === "status" ? defs.stages.get(f.id) ?? [] : undefined, allowArchived: true });
        if (!parsed.ok) throw invalid(parsed.message);
        return parsed.value;
      }
      if (info.attr === "board" && typeof v === "string" && !isUuid(v) && cc) {
        for (const b of cc.scope.boards.values()) if (b.key === v && cc.scope.grants.has(b.id)) return b.id;
        throw invalid(`There's no board "${v}".`);
      }
      // An unknown key is no account and matches nothing, so a filter can't probe which keys exist.
      if (info.attr === "client_account" && typeof v === "string" && !isUuid(v)) {
        if (!/^[a-z][a-z0-9_]{0,62}$/.test(v)) throw invalid("A client account is named by its key.");
        return sql`(SELECT ca.id FROM client_account ca WHERE ca.workspace_id = ${defs.workspaceId}::uuid AND ca.key = ${v})`;
      }
      if (!isUuid(v)) throw invalid(`${what} compares with an id.`);
      return v;
    }
    case "link":
      if (!isUuid(v)) throw invalid(`${what} compares with a record id.`);
      return v;
    default:
      throw invalid(`${what} can't be compared.`);
  }
}

const PG_TYPE: Partial<Record<Kind, string>> = {
  text: "text", number: "numeric", integer: "numeric", ref: "uuid", bool: "boolean",
  date: "date", daterange: "date", datetime: "timestamptz", multi: "uuid", link: "uuid",
};

function typed(kind: Kind, v: unknown): SQL {
  if (is(v, SQL)) return v;
  const t = PG_TYPE[kind];
  if (!t) throw invalid("That value can't be compared.");
  const param = kind === "text" ? normalise(v as string) : typeof v === "number" ? String(v) : v;
  return sql`${param}::${sql.raw(t)}`;
}

function typedArray(kind: Kind, vs: unknown[]): SQL {
  const t = PG_TYPE[kind]!;
  return sql`ARRAY[${sql.join(vs.map((v) => typed(kind, v)), sql`, `)}]::${sql.raw(t)}[]`;
}

const never = (e: SQL) => sql`COALESCE(${e}, false)`;
const OPS: Record<string, string> = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" };

let aliasCounter = 0;
const nextAlias = (p: string) => `${p}${++aliasCounter % 1_000_000}`;

function linkParts(cc: CompileContext, f: FieldDef, alias: string): { from: SQL; where: SQL; mine: SQL; edges: SQL; t: string; targetDefs?: ObjectTypeDef; order: SQL } {
  const targetId = f.options.targetObjectTypeId;
  const targetDefs = targetId ? cc.lookup(targetId) : undefined;
  const l = nextAlias("l");
  const t = nextAlias("t");
  const L = sql.identifier(l);
  const T = sql.identifier(t);
  const a = sql.identifier(alias);
  const inverse = f.options.inverseOf;
  const edgeField = inverse ?? f.id;
  const mine = inverse ? sql`${L}.to_record` : sql`${L}.from_record`;
  const theirs = inverse ? sql`${L}.from_record` : sql`${L}.to_record`;
  if (f.options.targetBoardIds) {
    const edges = sql`${L}.field_id = ${f.id}::uuid`;
    return {
      from: sql`record_link ${L} JOIN (${selectedTargets(cc.scope, f, cc.lookup)}) ${T} ON ${T}.id = ${theirs}`,
      where: sql`${edges} AND ${mine} = ${a}.id`,
      mine, edges, t, order: sql`${L}.position, ${L}.id`,
    };
  }
  if (!targetDefs) throw invalid(`${f.name}'s target type isn't available.`);
  return {
    from: sql`record_link ${L} JOIN ${ident(targetDefs.tableName)} ${T} ON ${T}.id = ${theirs}`,
    where: sql`${L}.field_id = ${edgeField}::uuid AND ${mine} = ${a}.id AND ${T}.archived_at IS NULL AND ${recordReadPredicate(cc.scope, targetDefs, t)}`,
    // `where` without the record, for a sort's join.
    mine, edges: sql`${L}.field_id = ${edgeField}::uuid AND ${T}.archived_at IS NULL AND ${recordReadPredicate(cc.scope, targetDefs, t)}`,
    t, targetDefs,
    // A forward link's position, a backlink's age (getRecord's orders).
    order: inverse ? sql`${L}.created_at, ${L}.id` : sql`${L}.position, ${L}.id`,
  };
}

export function compileCondition(cc: CompileContext, c: Condition, alias: string, depth = 0, inLinked = false): SQL {
  if (depth > MAX_DEPTH) throw invalid("That condition is nested too deeply.");
  if (!c || typeof c !== "object") throw invalid("A condition must be an object.");
  if ("all" in c) {
    if (!Array.isArray(c.all)) throw invalid("`all` takes a list.");
    return c.all.length ? sql`(${sql.join(c.all.map((x) => compileCondition(cc, x, alias, depth + 1, inLinked)), sql` AND `)})` : sql`true`;
  }
  if ("any" in c) {
    if (!Array.isArray(c.any)) throw invalid("`any` takes a list.");
    return c.any.length ? sql`(${sql.join(c.any.map((x) => compileCondition(cc, x, alias, depth + 1, inLinked)), sql` OR `)})` : sql`false`;
  }
  if ("not" in c) return sql`(NOT ${compileCondition({ ...cc, where: false }, c.not, alias, depth + 1, inLinked)})`;
  if ("event" in c) throw invalid("Event conditions can only be used in automations.");
  if ("linked" in c) {
    if (!c.linked || typeof c.linked !== "object") throw invalid("A linked condition needs a field.");
    if (cc.context === "access") throw invalid("Access rules can't look at linked records.");
    if (inLinked) throw invalid("A linked condition can't contain another linked condition.");
    // A link field hidden from the reader is refused like one that doesn't exist, or its edges could be
    // probed.
    const f = cc.defs.fields.find((x) => x.key === c.linked.field && !x.archivedAt && !cc.scope.rules.hidden.has(x.id));
    if (!f || fieldType(f.type).storage !== "link") throw invalid(`"${c.linked.field}" isn't a link field.`);
    const p = linkParts(cc, f, alias);
    if ("count" in c.linked) {
      const { op, value } = c.linked.count;
      if (!(op in OPS) || (op as string) === "neq" || !Number.isInteger(value) || value < 0) throw invalid("A link count compares with a whole number.");
      return sql`((SELECT count(*) FROM ${p.from} WHERE ${p.where}) ${sql.raw(OPS[op]!)} ${value})`;
    }
    if (!p.targetDefs) throw invalid("A condition on a linked field needs a single target type.");
    const inner = compileCondition({ ...cc, defs: p.targetDefs, where: false }, c.linked.where, p.t, depth + 1, true);
    if (c.linked.quantifier === "any") return sql`EXISTS (SELECT 1 FROM ${p.from} WHERE ${p.where} AND ${inner})`;
    if (c.linked.quantifier === "all") return sql`NOT EXISTS (SELECT 1 FROM ${p.from} WHERE ${p.where} AND NOT ${inner})`;
    throw invalid("A linked condition needs `any`, `all` or `count`.");
  }
  if (!("op" in c)) throw invalid("Unknown condition.");
  const info = resolveOperand(cc.defs, c.left, cc);
  const f = info.field;
  if (f && !specFor(f).operators.includes(c.op)) throw invalid(`"${c.op}" can't be used with ${f.name}.`);
  if (cc.context === "access" && f && fieldType(f.type).storage === "link") throw invalid("Access rules can't look at links.");
  const a = sql.identifier(alias);

  if (info.kind === "multi") {
    const m = sql.identifier(nextAlias("m"));
    const base = sql`FROM record_multi ${m} WHERE ${m}.record_id = ${a}.id AND ${m}.field_id = ${f!.id}::uuid`;
    switch (c.op) {
      case "is_empty": return sql`NOT EXISTS (SELECT 1 ${base})`;
      case "is_not_empty": return sql`EXISTS (SELECT 1 ${base})`;
      case "contains": return sql`EXISTS (SELECT 1 ${base} AND ${m}.value = ${typed("multi", resolveScalar(cc.defs, info, c.right, cc))})`;
      case "not_contains": return sql`NOT EXISTS (SELECT 1 ${base} AND ${m}.value = ${typed("multi", resolveScalar(cc.defs, info, c.right, cc))})`;
      case "contains_any": case "contains_all": {
        const vs = listOf(c.right).map((v) => resolveScalar(cc.defs, info, v, cc));
        const uniq = [...new Set(vs)];
        if (c.op === "contains_any") return sql`EXISTS (SELECT 1 ${base} AND ${m}.value = ANY(${typedArray("multi", uniq)}))`;
        return sql`((SELECT count(DISTINCT ${m}.value) ${base} AND ${m}.value = ANY(${typedArray("multi", uniq)})) = ${uniq.length})`;
      }
    }
    throw invalid(`"${c.op}" can't be used with ${f!.name}.`);
  }

  // Readable, non-archived targets only.
  if (info.kind === "link") {
    const p = linkParts(cc, f!, alias);
    const T = sql.identifier(p.t);
    switch (c.op) {
      case "is_empty": return sql`NOT EXISTS (SELECT 1 FROM ${p.from} WHERE ${p.where})`;
      case "is_not_empty": return sql`EXISTS (SELECT 1 FROM ${p.from} WHERE ${p.where})`;
      case "contains": return sql`EXISTS (SELECT 1 FROM ${p.from} WHERE ${p.where} AND ${T}.id = ${typed("link", resolveScalar(cc.defs, info, c.right, cc))})`;
      case "not_contains": return sql`NOT EXISTS (SELECT 1 FROM ${p.from} WHERE ${p.where} AND ${T}.id = ${typed("link", resolveScalar(cc.defs, info, c.right, cc))})`;
    }
    throw invalid(`"${c.op}" can't be used with ${f!.name}.`);
  }

  const e = info.expr(alias);
  const leaf = cc.where ? (x: SQL) => x : never;
  switch (c.op) {
    case "is_empty": return info.kind === "bool" ? sql`false` : sql`(${e} IS NULL)`;
    case "is_not_empty": return info.kind === "bool" ? sql`true` : sql`(${e} IS NOT NULL)`;
    case "eq": case "neq": case "gt": case "gte": case "lt": case "lte": {
      if (isBinding(c.right) && c.right.binding === "my_teams") throw invalid("my_teams needs `in`.");
      if (info.kind === "ref" && c.op !== "eq" && c.op !== "neq") throw invalid(`${f?.name ?? info.attr} can't be ordered.`);
      return leaf(sql`${e} ${sql.raw(OPS[c.op]!)} ${typed(info.kind, resolveScalar(cc.defs, info, c.right, cc))}`);
    }
    case "in": case "not_in": {
      const vs = listOf(c.right).flatMap((v) => {
        const r = resolveScalar(cc.defs, info, v, cc, true);
        return Array.isArray(r) ? r : [r];
      });
      if (!vs.length) return c.op === "in" ? sql`false` : never(sql`${e} IS NOT NULL`);
      const arr = typedArray(info.kind, vs);
      return c.op === "in" ? leaf(sql`${e} = ANY(${arr})`) : leaf(sql`NOT (${e} = ANY(${arr}))`);
    }
    case "contains": case "not_contains": {
      let yes: SQL;
      if (info.kind === "daterange") {
        yes = sql`${col(alias, f!.columnName!)} @> ${typed("date", resolveScalar(cc.defs, info, c.right, cc))}`;
      } else if (info.kind === "text") {
        const needle = resolveScalar(cc.defs, info, c.right, cc) as string;
        const pattern = `%${normalise(needle).replace(/[\\%_]/g, "\\$&")}%`;
        yes = sql`${e} LIKE ${pattern}`;
      } else throw invalid(`"${c.op}" can't be used with ${f?.name ?? info.attr}.`);
      return c.op === "contains" ? leaf(yes) : sql`(NOT ${never(yes)})`;
    }
  }
  throw invalid(`"${(c as { op: string }).op}" isn't a condition operator.`);
}

export function listOf(v: unknown): Value[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > 500) throw invalid("A list needs 1–500 values.");
  return v as Value[];
}

/** Stage and choice references become ids, so a saved condition survives relabelling. Throws `validation`. */
export function validateCondition(c: unknown, defs: ObjectTypeDef, context: ConditionContext, lookup: TypeDefsLookup): Condition {
  // A linked condition validates its `where` afresh, so depth alone never bounded this recursion.
  if (!nestingWithin(c, MAX_JSON_NESTING)) throw invalid("That condition is nested too deeply.");
  const walk = (x: Condition, depth: number, inLinked: boolean): Condition => {
    if (depth > MAX_DEPTH) throw invalid("That condition is nested too deeply.");
    if (!x || typeof x !== "object") throw invalid("A condition must be an object.");
    if ("all" in x) {
      if (!Array.isArray(x.all)) throw invalid("\"all\" takes a list of conditions.");
      return { all: x.all.map((y) => walk(y, depth + 1, inLinked)) };
    }
    if ("any" in x) {
      if (!Array.isArray(x.any)) throw invalid("\"any\" takes a list of conditions.");
      return { any: x.any.map((y) => walk(y, depth + 1, inLinked)) };
    }
    if ("not" in x) return { not: walk(x.not, depth + 1, inLinked) };
    if ("event" in x) {
      if (context !== "event") throw invalid("Event conditions can only be used in automations.");
      return x;
    }
    if ("linked" in x) {
      if (!x.linked || typeof x.linked !== "object") throw invalid("A linked condition needs a field.");
      if (context === "access") throw invalid("Access rules can't look at linked records.");
      if (inLinked) throw invalid("A linked condition can't contain another linked condition.");
      const f = defs.fields.find((y) => y.key === x.linked.field && !y.archivedAt);
      if (!f || fieldType(f.type).storage !== "link") throw invalid(`"${x.linked.field}" isn't a link field.`);
      if ("count" in x.linked) return x;
      const target = f.options.targetObjectTypeId ? lookup(f.options.targetObjectTypeId) : undefined;
      if (!target) throw invalid(`${f.name}'s target type isn't available.`);
      return { linked: { ...x.linked, where: validateCondition(x.linked.where, target, context, lookup) } } as Condition;
    }
    const info = resolveOperand(defs, x.left);
    if (info.field && !specFor(info.field).operators.includes(x.op)) throw invalid(`"${x.op}" can't be used with ${info.field.name}.`);
    if (info.field && context === "access" && isComputed(info.field)) throw invalid("Access rules can't look at calculated fields.");
    // Only the record's own values: never a link, never its parent.
    if (context === "access" && info.field && fieldType(info.field.type).storage === "link") throw invalid("Access rules can't look at links.");
    if (context === "access" && info.attr === "parent") throw invalid("Access rules can't look at the parent record.");
    const needsIds = info.field && ["status", "select", "multi_select", "tags"].includes(info.field.type);
    if (!needsIds || !("right" in x)) return x;
    const conv = (v: Value) => (isBinding(v) ? v : (resolveScalar(defs, info, v, null) as Value));
    return Array.isArray(x.right) ? ({ ...x, right: x.right.map(conv) } as Condition) : ({ ...x, right: conv(x.right as Value) } as Condition);
  };
  return walk(c as Condition, 0, false);
}

/**
 * `join` is a LEFT JOIN the expression reads, for the FROM of the query. It must match at most one row per
 * record, and gives NULL where there is none.
 */
export interface SortKey { expr: SQL; pgType: string; dir: "asc" | "desc"; join?: SQL }

/** Joined once: a lookup per record cost about 0.5 s of a list at 100k records. */
function nameOf(table: "principal" | "team" | "board", id: SQL, also?: (t: SQL) => SQL): { expr: SQL; join: SQL } {
  const t = sql`${sql.identifier(nextAlias("q_n"))}`;
  return { expr: sql`lower(${t}.name)`, join: sql`LEFT JOIN ${sql.identifier(table)} ${t} ON ${t}.id = ${id}${also ? sql` AND ${also(t)}` : sql``}` };
}

/** Missing is NULL, sorted last by the caller. */
export function sortExpr(cc: CompileContext, s: SortSpec, alias: string): SortKey {
  const info = resolveOperand(cc.defs, s.operand, cc);
  const dir = s.dir === "desc" ? "desc" : "asc";
  const f = info.field;
  const a = sql.identifier(alias);
  if (!f) {
    const map: Record<Kind, string> = { text: "text", integer: "numeric", datetime: "timestamptz", ref: "text", bool: "boolean" } as Record<Kind, string>;
    if (info.attr === "created_by" || info.attr === "updated_by")
      return { ...nameOf("principal", info.expr(alias)), pgType: "text", dir };
    if (info.attr === "board") {
      // A record read as a participant on a hidden board sorts as missing, so neither the order nor a page link
      // reveals that board's name.
      const readable = [...cc.scope.grants.keys()];
      if (!readable.length) return { expr: sql`NULL::text`, pgType: "text", dir };
      return {
        ...nameOf("board", sql`${a}.board_id`, (t) => sql`${t}.id = ANY(ARRAY[${sql.join(readable.map((id) => sql`${id}`), sql`, `)}]::uuid[])`),
        pgType: "text", dir,
      };
    }
    if (info.attr === "parent") return { expr: sql`(${info.expr(alias)})::text`, pgType: "text", dir };
    return { expr: info.expr(alias), pgType: map[info.kind] ?? "text", dir };
  }
  if (f.type === "link") {
    // By the first linked record's title among the targets the reader can READ, so a hidden first link sorts
    // as if it weren't there. One DISTINCT ON pass, joined, not a lookup per record.
    const p = linkParts(cc, f, alias);
    const J = sql.identifier(nextAlias("q_l"));
    return {
      expr: sql`${J}.k`, pgType: "text", dir,
      join: sql`LEFT JOIN (SELECT DISTINCT ON (${p.mine}) ${p.mine} AS rid, lower(${sql.identifier(p.t)}.title) AS k
        FROM ${p.from} WHERE ${p.edges} ORDER BY ${p.mine}, ${p.order}) ${J} ON ${J}.rid = ${a}.id`,
    };
  }
  if (!specFor(f).sortable) throw invalid(`${f.name} can't be sorted.`);
  const byChoice = (v: SQL) => {
    const ids = (f.options.choices ?? []).map((c) => c.id);
    return ids.length ? sql`array_position(ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[], ${v})` : sql`NULL::int`;
  };
  // By its first value (lowest ordinal). One DISTINCT ON pass, joined, not a lookup per record.
  const firstMulti = () => {
    const M = sql.identifier(nextAlias("q_f"));
    const q = sql.identifier(nextAlias("q_m"));
    return { value: sql`${M}.value`, join: sql`LEFT JOIN (SELECT DISTINCT ON (${q}.record_id) ${q}.record_id, ${q}.value FROM record_multi ${q}
      WHERE ${q}.field_id = ${f.id}::uuid ORDER BY ${q}.record_id, ${q}.ordinal) ${M} ON ${M}.record_id = ${a}.id` };
  };
  // Stage positions come from the definitions read in this snapshot, archived ones too, as a CASE. A stage
  // that no longer exists gives NULL.
  const stagePosition = (v: SQL) => {
    const stages = cc.defs.stages.get(f.id) ?? [];
    return stages.length
      ? sql`(CASE ${v} ${sql.join(stages.map((st) => sql`WHEN ${st.id}::uuid THEN ${st.position}::int`), sql` `)} END)`
      : sql`NULL::int`;
  };
  switch (f.type) {
    case "status": return { expr: stagePosition(info.expr(alias)), pgType: "int", dir };
    case "select": return { expr: byChoice(info.expr(alias)), pgType: "int", dir };
    case "multi_select": case "tags": { const m = firstMulti(); return { expr: byChoice(m.value), join: m.join, pgType: "int", dir }; }
    case "person": case "changed_by": return { ...nameOf("principal", info.expr(alias)), pgType: "text", dir };
    case "vote": {
      const V = sql.identifier(nextAlias("q_v"));
      const q = sql.identifier(nextAlias("q_m"));
      return { expr: sql`COALESCE(${V}.n, 0)`, pgType: "int", dir, join: sql`LEFT JOIN (SELECT ${q}.record_id, count(*)::int AS n FROM record_multi ${q}
        WHERE ${q}.field_id = ${f.id}::uuid GROUP BY ${q}.record_id) ${V} ON ${V}.record_id = ${a}.id` };
    }
    case "people": {
      const m = firstMulti();
      const n = nameOf("principal", m.value);
      return { expr: n.expr, join: sql`${m.join} ${n.join}`, pgType: "text", dir };
    }
    case "team": return { ...nameOf("team", info.expr(alias)), pgType: "text", dir };
    case "file": throw invalid(`${f.name} can't be sorted.`);
  }
  const t = PG_TYPE[info.kind];
  if (!t) throw invalid(`${f.name} can't be sorted.`);
  return { expr: info.expr(alias), pgType: t, dir };
}

/** Computed text is left out: a match could reveal a value the searcher may not see. */
export function searchPredicate(defs: ObjectTypeDef, alias: string, q: string, only?: { title: boolean; fieldIds: ReadonlySet<Id> }): SQL {
  const pattern = `%${normalise(q.trim()).replace(/[\\%_]/g, "\\$&")}%`;
  // By digits, however either is spaced, and without its leading 0: "020 7946 0958" is in "+44 20 7946
  // 0958".
  const digits = /^[\d\s()+.-]+$/.test(q.trim()) ? q.replace(/\D/g, "").replace(/^0+/, "") : "";
  const a = sql.identifier(alias);
  // `only`: a public reader searches the columns its view shows, never the words of a value it is shown
  // blank.
  const parts = !only || only.title ? [sql`${a}.title_norm LIKE ${pattern}`] : [];
  // Its ID, as it is written on the board ("VS-20").
  const id = only ? null : /^([a-z][a-z0-9]*)-(\d{1,15})$/i.exec(q.trim());
  if (id && id[1]!.toUpperCase() === defs.numberPrefix.toUpperCase()) parts.push(sql`${a}.number = ${Number(id[2])}::bigint`);
  for (const f of defs.fields)
    if (!f.archivedAt && f.columnName && !isComputed(f) && fieldType(f.type).norm && (!only || only.fieldIds.has(f.id))) {
      const text = col(alias, normColumnOf(f.columnName));
      const like = f.type === "phone" && digits.length >= 5
        ? sql`(${text} LIKE ${pattern} OR regexp_replace(${text}, '[^0-9]', '', 'g') LIKE ${`%${digits}%`})` : sql`${text} LIKE ${pattern}`;
      parts.push(only ? sql`(${like} AND NOT ${unreviewedAiMark(sql`${a}.id`, f.id)})` : like);
    }
  return parts.length ? sql`(${sql.join(parts, sql` OR `)})` : sql`false`;
}
