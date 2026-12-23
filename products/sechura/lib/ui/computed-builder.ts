import { FormulaError, parseFormula, type FType } from "@/lib/core/computed/formula";

/**
 * The live formula check is the SAME parser and type checker lib/core/computed uses. Nothing here decides
 * validity: the preview runs resolveComputedOptions against the real definitions.
 */

export type BuilderKind = "formula" | "lookup" | "rollup";
export type Agg = "count" | "sum" | "avg" | "min" | "max" | "progress";

export interface CatalogueField {
  key: string;
  name: string;
  type: string;
  /** Must match lib/core/computed/define.ts ftypeOf; null = unusable. */
  ftype: Exclude<FType, "blank"> | null;
  /** Link fields: the target type's key. */
  target?: string;
  targets?: string[];
}
export interface CatalogueComputed { key: string; name: string; type: BuilderKind; summary: string }
export interface CatalogueType {
  key: string;
  name: string;
  /** For a rollup over children. */
  children: string[];
  fields: CatalogueField[];
  computed: CatalogueComputed[];
}

export interface BuilderInput {
  objectType: string;
  kind: BuilderKind;
  key: string;
  name: string;
  formula: string;
  /** A link field key, "children" or "self". */
  via: string;
  childType: string;
  sourceType?: string;
  /** "" (none), "title", "$time" or a field key on the source type. */
  sourceField: string;
  agg: Agg;
}

export const AGG_LABELS: Record<Agg, string> = { count: "Count", sum: "Total", avg: "Average", min: "Earliest / smallest", max: "Latest / largest", progress: "Progress (% done)" };

/** Must satisfy the change-set KEY_RE. */
export { fieldKey } from "./keys";

/** As the server will check it. */
export function checkFormula(src: string, type: CatalogueType, selfKey: string): { ok: true; resultType: string } | { ok: false; message: string } {
  try {
    const p = parseFormula(src, (key) => {
      if (key === selfKey) throw new FormulaError("A formula can't read itself.");
      if (key === "title") return { id: "title", type: "text" };
      if (key === "number") return { id: "number", type: "number" };
      const f = type.fields.find((x) => x.key === key);
      return f?.ftype ? { id: f.key, type: f.ftype } : undefined;
    });
    return { ok: true, resultType: p.resultType };
  } catch (e) {
    if (e instanceof FormulaError) return { ok: false, message: e.message };
    throw e;
  }
}

/** Null for "self" (time entries). */
export function sourceTypeOf(types: readonly CatalogueType[], type: CatalogueType, input: Pick<BuilderInput, "via" | "childType" | "sourceType">): CatalogueType | null {
  if (input.via === "self") return null;
  const via = type.fields.find((f) => f.key === input.via);
  const key = input.via === "children" ? input.childType
    : via?.targets ? via.targets.find((key) => key === input.sourceType) : via?.target;
  return types.find((t) => t.key === key) ?? null;
}

/** As [value, label]. */
export function sourceChoices(kind: BuilderKind, agg: Agg, source: CatalogueType | null): Array<[string, string]> {
  if (!source) return [["$time", "Hours logged"]];
  const fields = source.fields.filter((f) => f.ftype);
  if (kind === "lookup") return [["title", "Title"], ...fields.map((f): [string, string] => [f.key, f.name])];
  const time: [string, string] = ["$time", "Hours logged"];
  if (agg === "progress") return source.fields.filter((f) => f.type === "status").map((f) => [f.key, f.name]);
  if (agg === "count") return [["", "Records (any)"]];
  if (agg === "sum" || agg === "avg") return [...fields.filter((f) => f.ftype === "number").map((f): [string, string] => [f.key, f.name]), ...(agg === "sum" ? [time] : [])];
  return fields.filter((f) => f.ftype === "number" || f.ftype === "date" || f.ftype === "datetime").map((f): [string, string] => [f.key, f.name]);
}

export function computedFieldOp(input: BuilderInput): Record<string, unknown> {
  const base = { op: "create_field", objectType: input.objectType, key: input.key, name: input.name.trim(), type: input.kind };
  if (input.kind === "formula") return { ...base, options: { formula: input.formula.trim() } };
  if (input.via === "self") return { ...base, options: { via: "self", sourceField: "$time", agg: "sum" } };
  const options: Record<string, unknown> = { via: input.via, sourceField: input.sourceField || null };
  if (input.sourceType) options.sourceType = input.sourceType;
  if (input.via === "children") options.childType = input.childType;
  if (input.kind === "rollup") options.agg = input.agg;
  return { ...base, options };
}
