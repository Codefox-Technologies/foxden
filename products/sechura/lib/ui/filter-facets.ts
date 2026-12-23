import type { FieldDef, FieldTypeKey, ObjectTypeDef } from "@/lib/core/types";
import type { Condition, Operand, SortSpec } from "@/lib/core/query/ast";
import type { FilterFacet, FilterOption } from "@/packages/brand/react/Filter";
import type { Person } from "./directory";
import { operandFrom, operandKey } from "./view-state";
import { isCalculated } from "./field-kinds";

/**
 * A condition the menu can't express is kept in `rest` and ANDed back unchanged, never dropped. Status
 * facets use stage KEYS; a saved condition holding a stage id reads as its key.
 */
export const SORT_FACET = "~sort";
export const GROUP_FACET = "~group";
export const EMPTY = "~empty";
export const ME = "@me";
/** For a calculated field: hidden values read as empty. */
export const SET = "~set";

const MULTI: readonly FieldTypeKey[] = ["multi_select", "tags", "people", "vote"];
export const SORTABLE: readonly FieldTypeKey[] = ["text", "email", "phone", "url", "number", "currency", "percent", "duration", "rating", "date", "datetime", "checkbox", "status", "select", "person", "formula", "lookup", "rollup", "link", "ai", "time", "country", "colour", "world_clock", "vote", "changed_by"];
export const GROUPABLE: readonly FieldTypeKey[] = ["status", "select", "person", "team", "checkbox"];
const facetName = (key: string) => `f.${key}`;
const active = (defs: ObjectTypeDef) => defs.fields.filter((f) => !f.archivedAt && !f.conversionId);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const stagesOf = (defs: ObjectTypeDef, f: FieldDef) =>
  [...(defs.stages.get(f.id) ?? [])].filter((s) => !s.archivedAt).sort((a, b) => a.position - b.position);

function optionsFor(f: FieldDef, defs: ObjectTypeDef, people: readonly Person[]): FilterOption[] | null {
  if (f.type === "ai" && f.options.resultType === "label")
    return [...(f.options.choices ?? []).filter((c) => !c.archived).map((c) => ({ value: c.id, label: c.label })), { value: EMPTY, label: "Not set" }];
  if (f.type === "ai" && f.options.resultType === "person")
    return [...people.map((p) => ({ value: p.id, label: p.name, avatar: true })), { value: EMPTY, label: "Nobody" }];
  if (isCalculated(f))
    return f.options.resultType === "checkbox"
      ? [{ value: "true", label: "Ticked" }, { value: "false", label: "Not ticked" }]
      : [{ value: SET, label: "Has a value" }, { value: EMPTY, label: "Empty" }];
  switch (f.type) {
    case "status":
      return [...stagesOf(defs, f).map((s) => ({ value: s.key, label: s.label })), { value: EMPTY, label: "Not set" }];
    case "select": case "multi_select": case "tags":
      return [...(f.options.choices ?? []).filter((c) => !c.archived).map((c) => ({ value: c.id, label: c.label })), { value: EMPTY, label: "Not set" }];
    case "checkbox":
      return [{ value: "true", label: "Ticked" }, { value: "false", label: "Not ticked" }];
    case "changed_by": case "vote": case "person": case "people":
      return [{ value: ME, label: "Me" }, ...people.map((p) => ({ value: p.id, label: p.name, avatar: true })), { value: EMPTY, label: "Nobody" }];
    case "date":
      return [{ value: "overdue", label: "Before today" }, { value: "today", label: "Today" }, { value: EMPTY, label: "No date" }];
    case "link": case "dependency":
      // Or to none the viewer can read: the server counts only those.
      return [{ value: SET, label: "Linked" }, { value: EMPTY, label: "Not linked" }];
    default:
      return null;
  }
}

function conditionFor(f: FieldDef, v: string): Condition {
  const left = { field: f.key };
  if (v === EMPTY) return { op: "is_empty", left };
  if (v === SET) return { op: "is_not_empty", left };
  if (f.type === "checkbox" || (isCalculated(f) && f.options.resultType === "checkbox")) return { op: "eq", left, right: v === "true" };
  if (f.type === "date") return { op: v === "overdue" ? "lt" : "eq", left, right: { binding: "today" } };
  const right = v === ME ? { binding: "me" as const } : v;
  return MULTI.includes(f.type) ? { op: "contains", left, right } : { op: "eq", left, right };
}

export function filterFacets(defs: ObjectTypeDef, people: readonly Person[]): FilterFacet[] {
  return active(defs).flatMap((f) => {
    const options = optionsFor(f, defs, people);
    return options ? [{ name: facetName(f.key), label: f.name, options, anyLabel: `Any ${f.name.toLowerCase()}` }] : [];
  });
}

export function groupFacet(defs: ObjectTypeDef): FilterFacet {
  return {
    name: GROUP_FACET, label: "Group", anyLabel: "No grouping",
    options: active(defs).filter((f) => GROUPABLE.includes(f.type) && f.columnName).map((f) => ({ value: `f.${f.key}`, label: f.name })),
  };
}

export function composeCondition(values: Record<string, string>, defs: ObjectTypeDef, rest: Condition[] = []): Condition | null {
  const parts = [...rest, ...active(defs).flatMap((f) => { const v = values[facetName(f.key)]; return v ? [conditionFor(f, v)] : []; })];
  return parts.length === 0 ? null : parts.length === 1 ? parts[0]! : { all: parts };
}

/** A stored condition may hold a stage id where the boundary uses the key. */
function stageKeyed(part: Condition, defs: ObjectTypeDef): Condition {
  if (!("op" in part) || (part.op !== "eq" && part.op !== "neq") || !("field" in part.left) || typeof part.right !== "string") return part;
  const left = part.left;
  const f = defs.fields.find((x) => x.key === left.field && x.type === "status");
  const stage = f ? defs.stages.get(f.id)?.find((s) => s.id === part.right) : undefined;
  return stage ? { ...part, right: stage.key } : part;
}

export function splitCondition(c: Condition | null, defs: ObjectTypeDef, people: readonly Person[]): { values: Record<string, string>; rest: Condition[] } {
  const values: Record<string, string> = {};
  const rest: Condition[] = [];
  const parts = !c ? [] : "all" in c ? c.all : [c];
  for (const part of parts) {
    const keyed = stageKeyed(part, defs);
    const match = active(defs).flatMap((f) => {
      if (values[facetName(f.key)] !== undefined) return [];
      const opts = optionsFor(f, defs, people) ?? [];
      const hit = opts.map((o) => (typeof o === "string" ? o : o.value)).find((v) => same(conditionFor(f, v), keyed));
      return hit === undefined ? [] : [[facetName(f.key), hit] as const];
    })[0];
    if (match) values[match[0]] = match[1];
    else rest.push(part);
  }
  return { values, rest };
}

export function menuValues(state: { filter: Condition | null; sort: SortSpec[]; groupBy: Operand | null }, defs: ObjectTypeDef, people: readonly Person[]) {
  const { values, rest } = splitCondition(state.filter, defs, people);
  if (state.sort[0]) values[SORT_FACET] = `${operandKey(state.sort[0].operand)}.${state.sort[0].dir}`;
  if (state.groupBy) values[GROUP_FACET] = operandKey(state.groupBy);
  return { values, rest };
}

export function applyMenuValues(values: Record<string, string>, rest: Condition[], defs: ObjectTypeDef): { filter: Condition | null; sort: SortSpec[]; groupBy: Operand | null } {
  const s = values[SORT_FACET];
  const dot = s ? s.lastIndexOf(".") : -1;
  const sortOperand = s ? operandFrom(s.slice(0, dot)) : null;
  return {
    filter: composeCondition(values, defs, rest),
    sort: sortOperand ? [{ operand: sortOperand, dir: s!.slice(dot + 1) === "desc" ? "desc" : "asc" }] : [],
    groupBy: values[GROUP_FACET] ? operandFrom(values[GROUP_FACET]!) : null,
  };
}
