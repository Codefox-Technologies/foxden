import { holdsValue } from "./field-kinds";
import type { Operand } from "@/lib/core/query/ast";
import type { FieldDef, ObjectTypeDef } from "@/lib/core/types";
import { summaryFits, type SummaryKind } from "@/lib/core/views/types";
import { rolesOf } from "@/lib/core/roles";

/** Client-safe; lib/ui/sections.ts asks the server for the figures. */
/** Not all plain grey: its group foot can split by them. */
const coloured = (f: FieldDef) => f.type === "select" && (f.options.choices ?? []).some((c) => !c.archived && !!c.colour && c.colour !== "grey");
/**
 * The first in the view's order. Each split is one more grouping set over every row of every section, so a
 * wide board stays bounded; any other dropdown splits when its header chooses it.
 */
export const DEFAULT_DROPDOWN_SPLITS = 4;

/**
 * Numbers sum, dates span, statuses split by colour, and so does a dropdown with coloured labels while
 * `dropdownRoom` allows. `firstStatus` is kept for callers that still pass it.
 */
export function defaultSummary(f: FieldDef, firstStatus: boolean, dropdownRoom = false): SummaryKind {
  void firstStatus;
  if (["number", "currency", "duration"].includes(f.type) || (["formula", "rollup", "ai"].includes(f.type) && ["number", "currency"].includes(f.options.resultType ?? ""))) return "sum";
  if (f.type === "date" || f.type === "datetime") return "span";
  if (f.type === "status") return "distribution";
  if (dropdownRoom && coloured(f)) return "distribution";
  return "none";
}

/**
 * The view's choice, else the default. The grouped-by field shows none: every row of a group holds the
 * same value.
 */
export function footerKinds(defs: ObjectTypeDef, columns: readonly string[], groupBy: Operand, chosen: Readonly<Record<string, SummaryKind>> = {}): Map<string, SummaryKind> {
  const shown = columns.flatMap((k) => defs.fields.filter((f) => f.key === k && !f.archivedAt && holdsValue(f)));
  const grouped = "field" in groupBy ? groupBy.field : null;
  // The status split goes to the main status once a person has chosen one and the view shows it; until then
  // to the first status column shown.
  const roles = rolesOf(defs);
  const main = roles.chosen.status && roles.status && roles.status.key !== grouped && shown.includes(roles.status) ? roles.status.key : null;
  const firstStatus = main ?? shown.find((f) => f.type === "status" && f.key !== grouped)?.key ?? null;
  const out = new Map<string, SummaryKind>();
  let dropdowns = 0;
  for (const f of shown) {
    if (f.key === grouped) continue;
    const byDefault = !(f.key in chosen);
    const want = chosen[f.key] ?? defaultSummary(f, f.key === firstStatus, dropdowns < DEFAULT_DROPDOWN_SPLITS);
    if (byDefault && want === "distribution" && f.type === "select") dropdowns++;
    if (want !== "none" && summaryFits(f, want)) out.set(f.key, want);
  }
  return out;
}
