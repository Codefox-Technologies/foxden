import type { FieldDef, FieldTypeKey } from "@/lib/core/types";

/**
 * Client components ask here: the registry is server code (it pulls node:crypto). Must match
 * lib/core/fields/registry.
 */
const LINK: readonly FieldTypeKey[] = ["link", "dependency"];
const NONE: readonly FieldTypeKey[] = ["button", "time_tracking"];

export const isLinkField = (f: Pick<FieldDef, "type">) => LINK.includes(f.type);
export const holdsValue = (f: Pick<FieldDef, "type">) => !NONE.includes(f.type);
const CALCULATED: readonly FieldTypeKey[] = ["formula", "lookup", "rollup", "ai"];
/** Read-only, computed by the worker. */
export const isCalculated = (f: Pick<FieldDef, "type">) => CALCULATED.includes(f.type);

// "Change type" targets and the filter builder's operators. Must match the registry.
const CMP = ["eq", "neq", "gt", "gte", "lt", "lte", "in", "not_in", "is_empty", "is_not_empty"];
const TEXT_OPS = [...CMP, "contains", "not_contains"];
const REF_OPS = ["eq", "neq", "in", "not_in", "is_empty", "is_not_empty"];
const MULTI_OPS = ["contains", "not_contains", "contains_any", "contains_all", "is_empty", "is_not_empty"];
const LINK_OPS = ["contains", "not_contains", "is_empty", "is_not_empty"];
const ONE_OF_OPS = ["eq", "neq", "in", "not_in", "is_empty", "is_not_empty"];
const CONVERTS: Partial<Record<FieldTypeKey, readonly FieldTypeKey[]>> = {
  text: ["long_text", "email", "phone", "url", "number", "select", "date"], long_text: ["text", "email", "phone", "url", "number"],
  email: ["text", "long_text"], phone: ["text", "long_text"], url: ["text", "long_text"], number: ["text", "long_text"],
  select: ["text", "long_text", "multi_select", "tags"], multi_select: ["select", "tags"], tags: ["select", "multi_select"],
  date: ["datetime", "text"], datetime: ["date", "text"], person: ["people"], people: ["person"],
};
const OPERATORS: Partial<Record<FieldTypeKey, readonly string[]>> = {
  text: TEXT_OPS, long_text: TEXT_OPS, email: TEXT_OPS, phone: TEXT_OPS, url: TEXT_OPS,
  number: CMP, currency: CMP, percent: CMP, duration: CMP, rating: CMP, date: CMP, datetime: CMP, date_range: [...CMP, "contains"],
  status: REF_OPS, select: REF_OPS, person: REF_OPS, team: REF_OPS, checkbox: ["eq", "neq"],
  multi_select: MULTI_OPS, tags: MULTI_OPS, people: MULTI_OPS, file: MULTI_OPS, link: LINK_OPS, dependency: LINK_OPS,
  signature: ["is_empty", "is_not_empty"], location: ["is_empty", "is_not_empty"],
  time: CMP, country: ONE_OF_OPS, colour: ONE_OF_OPS, world_clock: ONE_OF_OPS, vote: MULTI_OPS, changed_by: REF_OPS,
};
export const convertsTo = (type: FieldTypeKey): readonly FieldTypeKey[] => CONVERTS[type] ?? [];
export const operatorsOf = (type: FieldTypeKey): readonly string[] => OPERATORS[type] ?? [];
