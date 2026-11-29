import { TEXT_TYPES, NUMERIC_TYPES, type FieldType, type Operator, type FormDefinition } from "./schema";

export type ConditionFamily = "text" | "numeric" | "date" | "single" | "multi" | "bool" | "other";

export const OPERATORS_BY_FAMILY: Record<ConditionFamily, readonly Operator[]> = {
  text: ["is", "is_not", "contains", "not_contains", "starts_with", "is_empty", "is_not_empty"],
  numeric: ["is", "is_not", "gt", "gte", "lt", "lte", "is_empty", "is_not_empty"],
  date: ["is", "is_not", "before", "after", "is_empty", "is_not_empty"],
  single: ["is", "is_not", "is_empty", "is_not_empty"],
  multi: ["includes", "includes_any", "includes_all", "is_empty", "is_not_empty"],
  bool: ["is", "is_not", "is_empty", "is_not_empty"],
  other: ["is_empty", "is_not_empty"],
};

export function fieldFamily(t: FieldType): ConditionFamily {
  if (TEXT_TYPES.includes(t)) return "text";
  if (NUMERIC_TYPES.includes(t)) return "numeric";
  if (t === "date") return "date";
  if (t === "select" || t === "picture_choice") return "single";
  if (t === "multi_select" || t === "ranking") return "multi";
  if (t === "yes_no") return "bool";
  return "other";
}

/** Plain-English operator labels — the ONE operator map. */
export const OPERATOR_LABELS: Record<Operator, string> = {
  is: "is",
  is_not: "is not",
  contains: "contains",
  not_contains: "does not contain",
  starts_with: "starts with",
  is_empty: "is not answered",
  is_not_empty: "is answered",
  gt: "is greater than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  before: "is before",
  after: "is after",
  includes: "includes",
  includes_any: "includes any of",
  includes_all: "includes all of",
};

export const NO_VALUE_OPERATORS: ReadonlySet<Operator> = new Set(["is_empty", "is_not_empty"]);
export const ARRAY_OPERATORS: ReadonlySet<Operator> = new Set(["includes_any", "includes_all"]);

/** Family of a condition source (`field:`/`variable:`/`hidden:` ref); null when the ref doesn't resolve. */
export function sourceFamily(def: FormDefinition, source: string): ConditionFamily | null {
  const [kind, ref] = source.split(":");
  if (kind === "field") { const f = def.fields.find((f) => f.id === ref); return f ? fieldFamily(f.type) : null; }
  if (kind === "variable") { const v = def.variables.find((v) => v.name === ref); return v ? (v.type === "number" ? "numeric" : "text") : null; }
  if (kind === "hidden") return def.hiddenFields.includes(ref) ? "text" : null;
  return null;
}
