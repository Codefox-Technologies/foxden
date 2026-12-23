import { sql, type SQL } from "drizzle-orm";
import { DomainError } from "@/lib/core/errors";
import { fieldType, isComputed, specFor } from "@/lib/core/fields/registry";
import { normalise, normaliseForIndex } from "@/lib/core/normalise";
import type { Condition } from "@/lib/core/query/ast";
import {
  compileCondition, isBinding, listOf, MAX_DEPTH, resolveOperand, resolveScalar, type CompileContext, type OperandInfo,
} from "@/lib/core/query/compile";
import type { Id, ObjectTypeDef } from "@/lib/core/types";
import type { AccessScope } from "../boards";
import type { RecordAccessView } from "../decision";
import type { RecordRule, RuleAction } from "./model";
import { isUuid } from "@/lib/ids";

/**
 * Record rules in both forms, the yes/no form (`passesRules`) and the SQL form (`rulesSql`), resolved by
 * the compiler's own `resolveOperand` / `resolveScalar`, so the two can't type a value differently.
 * A rule whose condition no longer compiles fails CLOSED in both: it denies, never allows.
 */

export function rulesFor(scope: AccessScope, typeId: Id, boardId: Id, action: RuleAction): RecordRule[] {
  const out: RecordRule[] = [];
  for (const r of scope.rules.record) if (r.objectTypeId === typeId && (r.boardId === null || r.boardId === boardId) && r.actions.includes(action)) out.push(r);
  return out;
}

function contextFor(scope: AccessScope, defs: ObjectTypeDef): CompileContext {
  return { defs, scope, env: scope.rules.env!, lookup: (id) => (id === defs.id ? defs : undefined), context: "access" };
}

export function rulesSql(scope: AccessScope, defs: ObjectTypeDef, rules: RecordRule[], alias: string): SQL {
  if (!rules.length) return sql`true`;
  const cc = contextFor(scope, defs);
  const parts = rules.map((r) => {
    try { return compileCondition(cc, r.condition, alias); } catch { return sql`false`; }
  });
  return parts.length === 1 ? parts[0]! : sql`(${sql.join(parts, sql` AND `)})`;
}

export function passesRules(scope: AccessScope, rec: RecordAccessView, action: RuleAction): boolean {
  const rules = rulesFor(scope, rec.objectTypeId, rec.boardId, action);
  if (!rules.length) return true;
  const defs = scope.rules.defs.get(rec.objectTypeId);
  if (!defs) return false;
  const cc = contextFor(scope, defs);
  for (const r of rules) {
    let ok = false;
    try { ok = evalCondition(cc, r.condition, rec, 0); } catch { ok = false; }
    if (!ok) return false;
  }
  return true;
}

const invalid = (m: string) => new DomainError("validation", m);

/** Byte order of the UTF-8 encodings: the `C` collation every normalised column uses. */
function cmpText(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function leftOf(defs: ObjectTypeDef, info: OperandInfo, v: RecordAccessView): unknown {
  if (info.attr) {
    switch (info.attr) {
      case "title": return v.title === undefined ? null : normaliseForIndex(v.title);
      case "number": return v.number ?? null;
      case "board": return v.boardId;
      case "created_at": return v.createdAt ?? null;
      case "updated_at": return v.updatedAt ?? null;
      case "created_by": return v.createdBy ?? null;
      case "updated_by": return v.updatedBy ?? null;
      case "archived": return v.archivedAt !== null;
      case "client_account": return v.clientAccountId;
      default: throw invalid("Access rules can't look at the parent record.");
    }
  }
  const f = info.field!;
  const raw = v.values?.[f.key];
  if (raw === undefined || raw === null) return info.kind === "multi" ? [] : null;
  if (f.type === "status") return defs.stages.get(f.id)?.find((s) => s.key === raw)?.id ?? null;
  if (info.kind === "text") return typeof raw === "string" ? normaliseForIndex(raw) : null;
  return raw;
}

/** a ⋚ b for one value kind: <0, 0, >0. Both non-null. */
function compare(kind: OperandInfo["kind"], a: unknown, b: unknown): number {
  switch (kind) {
    case "text": return cmpText(String(a), normalise(String(b)));
    case "number": case "integer": return Number(a) - Number(b);
    case "date": return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
    case "daterange": {
      const lo = (a as { start: string }).start;
      return lo < String(b) ? -1 : lo > String(b) ? 1 : 0;
    }
    case "datetime": return new Date(a as string | Date).getTime() - new Date(b as string).getTime();
    case "bool": return Number(a === true) - Number(b === true);
    case "ref": case "multi": case "link": return a === b ? 0 : 1;
    default: throw invalid("That value can't be compared.");
  }
}

/** A key with no account equals nothing and differs from nothing, like the SQL lookup's NULL. */
const NO_ACCOUNT = Symbol("no account");
function scalarOf(cc: CompileContext, info: OperandInfo, x: unknown, list = false): unknown {
  if (info.attr === "client_account" && typeof x === "string" && !isUuid(x)) {
    resolveScalar(cc.defs, info, x as never, cc); // the key's grammar, refused as the SQL form refuses it
    return cc.scope.rules.accounts.get(x) ?? NO_ACCOUNT;
  }
  return resolveScalar(cc.defs, info, x as never, cc, list);
}

function evalCondition(cc: CompileContext, c: Condition, v: RecordAccessView, depth: number): boolean {
  if (depth > MAX_DEPTH) throw invalid("That condition is nested too deeply.");
  if (!c || typeof c !== "object") throw invalid("A condition must be an object.");
  if ("all" in c) {
    if (!Array.isArray(c.all)) throw invalid("`all` takes a list.");
    return c.all.every((x) => evalCondition(cc, x, v, depth + 1));
  }
  if ("any" in c) {
    if (!Array.isArray(c.any)) throw invalid("`any` takes a list.");
    return c.any.some((x) => evalCondition(cc, x, v, depth + 1));
  }
  if ("not" in c) return !evalCondition(cc, c.not, v, depth + 1);
  if ("event" in c || "linked" in c || !("op" in c)) throw invalid("Access rules can't use that condition.");
  const info = resolveOperand(cc.defs, c.left, cc);
  const f = info.field;
  if (f && !specFor(f).operators.includes(c.op)) throw invalid(`"${c.op}" can't be used with ${f.name}.`);
  if (f && (fieldType(f.type).storage === "link" || isComputed(f))) throw invalid("Access rules can't look at links or calculated fields.");
  const left = leftOf(cc.defs, info, v);

  if (info.kind === "multi") {
    const set = left as unknown[];
    switch (c.op) {
      case "is_empty": return set.length === 0;
      case "is_not_empty": return set.length > 0;
      case "contains": return set.includes(resolveScalar(cc.defs, info, c.right, cc));
      case "not_contains": return !set.includes(resolveScalar(cc.defs, info, c.right, cc));
      case "contains_any": case "contains_all": {
        const want = [...new Set(listOf(c.right).map((x) => resolveScalar(cc.defs, info, x, cc)))];
        return c.op === "contains_any" ? want.some((x) => set.includes(x)) : want.every((x) => set.includes(x));
      }
    }
    throw invalid(`"${c.op}" can't be used with ${f!.name}.`);
  }

  switch (c.op) {
    case "is_empty": return info.kind === "bool" ? false : left === null;
    case "is_not_empty": return info.kind === "bool" ? true : left !== null;
    case "eq": case "neq": case "gt": case "gte": case "lt": case "lte": {
      if (isBinding(c.right) && c.right.binding === "my_teams") throw invalid("my_teams needs `in`.");
      if (info.kind === "ref" && c.op !== "eq" && c.op !== "neq") throw invalid("That can't be ordered.");
      const right = scalarOf(cc, info, c.right);
      if (left === null || right === NO_ACCOUNT) return false;
      const d = compare(info.kind, left, right);
      switch (c.op) {
        case "eq": return d === 0;
        case "neq": return d !== 0;
        case "gt": return d > 0;
        case "gte": return d >= 0;
        case "lt": return d < 0;
        case "lte": return d <= 0;
      }
      return false;
    }
    case "in": case "not_in": {
      const vs = listOf(c.right).flatMap((x) => {
        const r = scalarOf(cc, info, x, true);
        return Array.isArray(r) ? r : [r];
      });
      if (!vs.length) return c.op === "in" ? false : left !== null;
      if (left === null) return false;
      const hit = vs.some((x) => x !== NO_ACCOUNT && compare(info.kind, left, x) === 0);
      // SQL's NOT (x = ANY(list)) is NULL, so false, when the list holds a NULL and nothing matched.
      return c.op === "in" ? hit : !hit && !vs.includes(NO_ACCOUNT);
    }
    case "contains": case "not_contains": {
      let yes: boolean;
      if (info.kind === "daterange") {
        const d = String(resolveScalar(cc.defs, info, c.right, cc));
        const r = left as { start: string; end: string } | null;
        yes = !!r && r.start <= d && d <= r.end;
      } else if (info.kind === "text") {
        const needle = normalise(String(resolveScalar(cc.defs, info, c.right, cc)));
        yes = left !== null && String(left).includes(needle);
      } else throw invalid(`"${c.op}" can't be used here.`);
      return c.op === "contains" ? yes : !yes;
    }
  }
  throw invalid(`"${(c as { op: string }).op}" isn't a condition operator.`);
}

/** Every field a condition reads, on its own type and (through `linked`) on link targets. */
export function fieldsReadBy(c: Condition, defs: ObjectTypeDef, lookup: (id: Id) => ObjectTypeDef | undefined): Array<{ defs: ObjectTypeDef; id: Id }> {
  const out: Array<{ defs: ObjectTypeDef; id: Id }> = [];
  const walk = (x: Condition, d: ObjectTypeDef): void => {
    if (!x || typeof x !== "object") return;
    if ("all" in x) return x.all.forEach((y) => walk(y, d));
    if ("any" in x) return x.any.forEach((y) => walk(y, d));
    if ("not" in x) return walk(x.not, d);
    if ("event" in x) {
      if (x.event === "actor_is") return;
      const f = d.fields.find((y) => y.key === x.field);
      if (f) out.push({ defs: d, id: f.id });
      return;
    }
    if ("linked" in x) {
      const f = d.fields.find((y) => y.key === x.linked.field);
      if (!f) return;
      out.push({ defs: d, id: f.id });
      const t = f.options.targetObjectTypeId ? lookup(f.options.targetObjectTypeId) : undefined;
      if (t && "where" in x.linked) walk(x.linked.where, t);
      return;
    }
    if ("left" in x && "field" in x.left) {
      const f = d.fields.find((y) => y.key === (x.left as { field: string }).field);
      if (f) out.push({ defs: d, id: f.id });
    }
  };
  walk(c, defs);
  return out;
}
