import { DomainError } from "@/lib/core/errors";
import type { ObjectTypeDef } from "@/lib/core/types";
import { isComputed } from "@/lib/core/fields/registry";
import { cellFields } from "./cells";
import { attrLabels } from "@/lib/core/roles";

/** Calculated fields are exported, never imported. */
const importable = (defs: ObjectTypeDef) => cellFields(defs).filter((f) => !isComputed(f));

/** By position (headers may repeat): the title, a field key, or null to skip the column. */
export type MappingTarget = "title" | { field: string } | null;
export interface ImportMapping { columns: MappingTarget[] }

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");
const TITLE_HEADERS = new Set(["title", "name"]);

/** A first guess, by field name or key. */
export function suggestMapping(defs: ObjectTypeDef, headers: string[]): ImportMapping {
  const fields = importable(defs);
  const used = new Set<string>();
  let title = false;
  const columns = headers.map((h): MappingTarget => {
    const n = norm(h);
    const f = fields.find((x) => !used.has(x.key) && (norm(x.name) === n || norm(x.key) === n));
    if (f) { used.add(f.key); return { field: f.key }; }
    // What an export heads its Title column.
    if (!title && (TITLE_HEADERS.has(n) || n === norm(attrLabels(defs).title))) { title = true; return "title"; }
    return null;
  });
  // The first unmapped text-looking column.
  if (!title) {
    const i = columns.findIndex((c) => c === null);
    if (i >= 0 && headers.length && norm(headers[i]!) !== "id" && norm(headers[i]!) !== norm(attrLabels(defs).number)) columns[i] = "title";
  }
  return { columns };
}

export function validateMapping(defs: ObjectTypeDef, headers: string[], raw: unknown): ImportMapping {
  const invalid = (m: string) => new DomainError("validation", m);
  const cols = (raw as { columns?: unknown })?.columns;
  if (!Array.isArray(cols) || cols.length !== headers.length) throw invalid("The mapping must list every column of the file.");
  const fields = new Map(importable(defs).map((f) => [f.key, f]));
  const seen = new Set<string>();
  let titles = 0;
  const columns = cols.map((c, i): MappingTarget => {
    if (c === null || c === undefined) return null;
    if (c === "title") { titles++; return "title"; }
    const key = (c as { field?: unknown }).field;
    if (typeof key !== "string") throw invalid(`Column "${headers[i]}" has an unreadable mapping.`);
    const f = fields.get(key);
    if (!f) throw invalid(`Column "${headers[i]}" maps to "${key}", which can't be imported into.`);
    if (f.conversionId) throw invalid(`${f.name} is being converted; try again when it's done.`);
    if (seen.has(key)) throw invalid(`Two columns map to ${f.name}.`);
    seen.add(key);
    return { field: key };
  });
  if (titles !== 1) throw invalid("Map exactly one column to the record title.");
  return { columns };
}
