import type { Condition, Value } from "@/lib/core/query/ast";
import { DomainError } from "@/lib/core/errors";

/**
 * A condition over SYSTEM rows (time entries, bookings). Rows are not records, so the query compiler
 * doesn't apply: operands are compared in JS. Anything but comparisons and all / any / not is refused at
 * publish.
 */
export const TIME_ENTRY_PROPS = ["principal", "source", "billable", "duration_s", "minutes", "hours", "started_at", "ended_at", "note"] as const;
export const BOOKING_PROPS = ["resource", "start", "end", "exclusive", "note"] as const;

const invalid = (m: string) => new DomainError("validation", m);

export function validateRowCondition(c: unknown, props: readonly string[], depth = 0): void {
  if (depth > 3) throw invalid("That row condition is nested too deeply.");
  if (!c || typeof c !== "object") throw invalid("A row condition must be an object.");
  const o = c as Record<string, unknown>;
  if (Array.isArray(o.all)) return o.all.forEach((x) => validateRowCondition(x, props, depth + 1));
  if (Array.isArray(o.any)) return o.any.forEach((x) => validateRowCondition(x, props, depth + 1));
  if ("not" in o) return validateRowCondition(o.not, props, depth + 1);
  const left = o.left as { field?: unknown } | undefined;
  if (typeof o.op !== "string" || !left || typeof left.field !== "string" || !props.includes(left.field))
    throw invalid(`Row conditions compare one of: ${props.join(", ")}.`);
  if (!["eq", "neq", "gt", "gte", "lt", "lte", "is_empty", "is_not_empty", "in", "not_in"].includes(o.op))
    throw invalid(`"${o.op}" can't be used on rows.`);
}

const cmp = (a: unknown, b: unknown): number =>
  typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));

export function rowMatches(c: Condition | undefined, row: Record<string, unknown>): boolean {
  if (!c) return true;
  if ("all" in c) return c.all.every((x) => rowMatches(x, row));
  if ("any" in c) return c.any.some((x) => rowMatches(x, row));
  if ("not" in c) return !rowMatches(c.not, row);
  if (!("op" in c) || !("field" in c.left)) return false;
  const v = row[c.left.field];
  const empty = v === null || v === undefined || v === "";
  switch (c.op) {
    case "is_empty": return empty;
    case "is_not_empty": return !empty;
    case "eq": return !empty && v === (c.right as Value);
    case "neq": return empty || v !== (c.right as Value);
    case "gt": return !empty && cmp(v, c.right) > 0;
    case "gte": return !empty && cmp(v, c.right) >= 0;
    case "lt": return !empty && cmp(v, c.right) < 0;
    case "lte": return !empty && cmp(v, c.right) <= 0;
    case "in": return !empty && (c.right as Value[]).includes(v as Value);
    case "not_in": return empty || !(c.right as Value[]).includes(v as Value);
    default: return false;
  }
}
