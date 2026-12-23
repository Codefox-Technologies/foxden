import type { Condition, Operand, Value } from "@/lib/core/query/ast";
import type { FieldDef, ObjectTypeDef } from "@/lib/core/types";
import { isCalculated, operatorsOf } from "./field-kinds";
import { attrLabels } from "@/lib/core/roles";

/**
 * A root join (all / any) of rules and one level of rule groups. Anything deeper or of another shape is
 * kept as `rest` and ANDed back untouched, never dropped.
 */
export type Join = "all" | "any";
export interface Rule { kind: "rule"; left: string; op: string; value: unknown }
export interface Group { kind: "group"; join: Join; rules: Rule[] }
export interface RuleSet { join: Join; items: Array<Rule | Group>; rest: Condition[] }

/** `f.<field>` or `a.title`. */
const operandOf = (k: string): Operand => (k.startsWith("a.") ? { attr: k.slice(2) as "title" } : { field: k.slice(2) });
const keyOf = (o: Operand) => ("attr" in o ? `a.${o.attr}` : `f.${o.field}`);

/** The registry's subset. */
export function operatorsFor(f: FieldDef | null): Array<[string, string]> {
  if (!f) return [["contains", "contains"], ["not_contains", "doesn't contain"], ["eq", "is"], ["neq", "isn't"]];
  const ops = isCalculated(f) ? ["is_empty", "is_not_empty"] : [...operatorsOf(f.type)];
  const words: Record<string, string> = {
    eq: f.type === "date" || f.type === "datetime" ? "is on" : "is", neq: "isn't", gt: f.type === "date" || f.type === "datetime" ? "is after" : "is more than",
    gte: "is at least", lt: f.type === "date" || f.type === "datetime" ? "is before" : "is less than", lte: "is at most",
    contains: f.type === "link" || f.type === "dependency" ? "is linked to" : ["multi_select", "tags", "people", "vote"].includes(f.type) ? "includes" : "contains",
    not_contains: f.type === "link" || f.type === "dependency" ? "isn't linked to" : ["multi_select", "tags", "people", "vote"].includes(f.type) ? "doesn't include" : "doesn't contain",
    is_empty: "is empty", is_not_empty: "isn't empty",
  };
  return ops.filter((o) => words[o]).map((o) => [o, words[o]!]);
}

export const takesValue = (op: string) => op !== "is_empty" && op !== "is_not_empty";

/**
 * The title, then every live field with operators. Link fields only where the builder has a board to look
 * records up on: a colour rule is evaluated in the browser, which holds no link ids.
 */
export function filterableFields(defs: ObjectTypeDef, opts: { links?: boolean } = {}): Array<{ key: string; label: string; field: FieldDef | null }> {
  const never = ["file", "signature", "location", "date_range", ...(opts.links ? [] : ["link", "dependency"])];
  return [
    { key: "a.title", label: attrLabels(defs).title, field: null },
    ...defs.fields.filter((f) => !f.archivedAt && !f.conversionId && operatorsFor(f).length > 0 && !never.includes(f.type))
      .map((f) => ({ key: `f.${f.key}`, label: f.name, field: f })),
  ];
}

function ruleOf(c: Condition): Rule | null {
  if (!("op" in c) || !("left" in c)) return null;
  if (c.op === "in" || c.op === "not_in" || c.op === "contains_any" || c.op === "contains_all") return null;
  return { kind: "rule", left: keyOf(c.left), op: c.op, value: "right" in c ? c.right : null };
}

export function parseRules(c: Condition | null): RuleSet {
  const out: RuleSet = { join: "all", items: [], rest: [] };
  if (!c) return out;
  const top: Condition[] = "all" in c ? c.all : "any" in c ? c.any : [c];
  out.join = "any" in c ? "any" : "all";
  for (const part of top) {
    const r = ruleOf(part);
    if (r) { out.items.push(r); continue; }
    if ("all" in part || "any" in part) {
      const inner = "all" in part ? part.all : part.any;
      const rules = inner.map(ruleOf);
      if (rules.every((x): x is Rule => !!x)) { out.items.push({ kind: "group", join: "all" in part ? "all" : "any", rules }); continue; }
    }
    // An `any` root can't carry a rest (it would change the meaning): keep everything as rest.
    if (out.join === "any") return { join: "all", items: [], rest: [c] };
    out.rest.push(part);
  }
  return out;
}

function conditionOf(r: Rule): Condition | null {
  const left = operandOf(r.left);
  if (!takesValue(r.op)) return { op: r.op as "is_empty", left };
  if (r.value === null || r.value === undefined || r.value === "") return null; // Not finished yet
  return { op: r.op as "eq", left, right: r.value as Value };
}

/** A saved condition must not silently lose a half-finished part, even in a group. */
export function completeRules(set: RuleSet): boolean {
  return (set.items.length > 0 || set.rest.length > 0) && set.items.every((item) =>
    item.kind === "rule" ? !!conditionOf(item) : item.rules.length > 0 && item.rules.every((r) => !!conditionOf(r)));
}

/** Unfinished rules are left out; null for "no filter". */
export function composeRules(set: RuleSet): Condition | null {
  const parts: Condition[] = [];
  for (const it of set.items) {
    if (it.kind === "rule") { const c = conditionOf(it); if (c) parts.push(c); continue; }
    const inner = it.rules.map(conditionOf).filter((x): x is Condition => !!x);
    if (inner.length === 1) parts.push(inner[0]!);
    else if (inner.length > 1) parts.push(it.join === "all" ? { all: inner } : { any: inner });
  }
  const main: Condition | null = parts.length === 0 ? null : parts.length === 1 ? parts[0]! : set.join === "all" ? { all: parts } : { any: parts };
  const all = [...set.rest, ...(main ? [main] : [])];
  return all.length === 0 ? null : all.length === 1 ? all[0]! : { all };
}

export const countRules = (set: RuleSet) => set.items.reduce((n, it) => n + (it.kind === "rule" ? 1 : it.rules.length), 0) + set.rest.length;

export function personCondition(defs: ObjectTypeDef, personId: string): Condition | null {
  const parts: Condition[] = defs.fields.filter((f) => !f.archivedAt && (f.type === "person" || f.type === "people"))
    .map((f) => (f.type === "person" ? { op: "eq", left: { field: f.key }, right: personId } : { op: "contains", left: { field: f.key }, right: personId }) as Condition);
  return parts.length === 0 ? null : parts.length === 1 ? parts[0]! : { any: parts };
}

/** The first matching part, and the filter without it. */
export function splitPerson(defs: ObjectTypeDef, c: Condition | null): { person: string | null; rest: Condition | null } {
  if (!c) return { person: null, rest: null };
  const parts: Condition[] = "all" in c ? c.all : [c];
  for (const [i, p] of parts.entries()) {
    const id = personOf(defs, p);
    if (id) {
      const others = parts.filter((_, j) => j !== i);
      return { person: id, rest: others.length === 0 ? null : others.length === 1 ? others[0]! : { all: others } };
    }
  }
  return { person: null, rest: c };
}
function personOf(defs: ObjectTypeDef, p: Condition): string | null {
  const cand = "op" in p && "right" in p && typeof p.right === "string" ? p.right : "any" in p && p.any[0] && "right" in p.any[0] && typeof p.any[0].right === "string" ? p.any[0].right : null;
  return cand && JSON.stringify(personCondition(defs, cand)) === JSON.stringify(p) ? cand : null;
}

export function withPerson(defs: ObjectTypeDef, c: Condition | null, personId: string | null): Condition | null {
  const { rest } = splitPerson(defs, c);
  const pc = personId ? personCondition(defs, personId) : null;
  if (!pc) return rest;
  if (!rest) return pc;
  return { all: [...("all" in rest ? rest.all : [rest]), pc] };
}
