import { normalise } from "@/lib/core/normalise";
import type { Condition, Operand, Value } from "@/lib/core/query/ast";
import type { FieldDef, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import type { ColourRule } from "@/lib/core/views/types";

/**
 * Evaluated in the browser over the values the reader already holds, so a rule learns nothing the row
 * doesn't show. Saved conditions name stages by id while a row holds stage KEYS, so stages are mapped.
 * `undefined` = the rule can't be evaluated here: it is skipped, and the colour panel warns. `today` and
 * `now` are read at evaluation.
 */
export interface EvalEnv { me: string; today: string; now: Date }

export interface Tints {
  row: { colour: string; name: string | null } | null;
  /** Column key to the first matching cell rule. */
  cells: Map<string, { colour: string; name: string | null }>;
}

type Field = FieldDef | { key: string; type: "attr" };

function operandField(defs: ObjectTypeDef, o: Operand): Field | undefined {
  if ("attr" in o) return ["title", "number", "created_at", "updated_at", "created_by", "updated_by"].includes(o.attr) ? { key: o.attr, type: "attr" } : undefined;
  return defs.fields.find((f) => f.key === o.field && !f.archivedAt);
}

function read(row: RecordRow, f: Field): unknown {
  if (f.type === "attr") {
    switch (f.key) {
      case "title": return row.title;
      case "number": return row.number;
      case "created_at": return new Date(row.createdAt).toISOString();
      case "updated_at": return new Date(row.updatedAt).toISOString();
      case "created_by": return row.createdBy;
      case "updated_by": return row.updatedBy;
      default: return null;
    }
  }
  const v = row.values[f.key];
  return v === undefined ? null : v;
}

/** Stage ids become keys, bindings are resolved. */
function want(defs: ObjectTypeDef, f: Field, v: Value, env: EvalEnv): unknown {
  if (v !== null && typeof v === "object" && "binding" in v) {
    switch (v.binding) {
      case "me": return env.me;
      case "today": return env.today;
      case "now": return env.now.toISOString();
      default: return undefined;
    }
  }
  if (f.type === "status" && typeof v === "string") return defs.stages.get(f.id)?.find((s) => s.id === v || s.key === v)?.key ?? v;
  return v;
}

const empty = (x: unknown) => x === null || x === undefined || x === "" || (Array.isArray(x) && x.length === 0);

function compare(f: Field, a: unknown, b: unknown): number | null {
  if (empty(a) || empty(b)) return null;
  if (f.type === "date_range") a = (a as { start: string }).start;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" || typeof b === "boolean") return a === b ? 0 : null;
  const sa = String(a), sb = String(b);
  // As ISO text; a date against a datetime compares the day.
  if (f.type === "date" || f.type === "datetime" || f.type === "date_range" || /^\d{4}-\d{2}-\d{2}/.test(sa)) {
    const n = Math.min(sa.length, sb.length) === 10 ? 10 : Math.max(sa.length, sb.length);
    return sa.slice(0, n) < sb.slice(0, n) ? -1 : sa.slice(0, n) > sb.slice(0, n) ? 1 : 0;
  }
  if (typeof a === "number") { const nb = Number(b); return Number.isFinite(nb) ? a - nb : null; }
  return sa.localeCompare(sb, "en", { sensitivity: "base" });
}

export function evaluate(defs: ObjectTypeDef, c: Condition, row: RecordRow, env: EvalEnv): boolean | undefined {
  if ("all" in c) { let out: boolean | undefined = true; for (const x of c.all) { const r = evaluate(defs, x, row, env); if (r === undefined) return undefined; out = out && r; } return out; }
  if ("any" in c) { let out: boolean | undefined = false; for (const x of c.any) { const r = evaluate(defs, x, row, env); if (r === undefined) return undefined; out = out || r; } return out; }
  if ("not" in c) { const r = evaluate(defs, c.not, row, env); return r === undefined ? undefined : !r; }
  if (!("op" in c)) return undefined; // Linked and event conditions need the server
  const f = operandField(defs, c.left);
  if (!f) return undefined;
  const v = read(row, f);
  const equal = (w: unknown) => f.type === "checkbox" ? !!v === !!w
    : typeof v === "string" && typeof w === "string" ? normalise(v) === normalise(w) : compare(f, v, w) === 0;
  switch (c.op) {
    case "is_empty": return f.type !== "checkbox" && empty(v);
    case "is_not_empty": return f.type === "checkbox" || !empty(v);
    case "eq": case "neq": {
      const w = want(defs, f, c.right, env);
      if (v == null && f.type !== "checkbox") return false;
      const same = equal(w);
      return c.op === "eq" ? same : !same;
    }
    case "gt": case "gte": case "lt": case "lte": {
      const r = compare(f, v, want(defs, f, c.right, env));
      if (r === null) return false;
      return c.op === "gt" ? r > 0 : c.op === "gte" ? r >= 0 : c.op === "lt" ? r < 0 : r <= 0;
    }
    case "in": case "not_in": {
      if (v == null && f.type !== "checkbox") return false;
      const hit = c.right.some((x) => equal(want(defs, f, x, env)));
      return c.op === "in" ? hit : !hit;
    }
    case "contains": case "not_contains": {
      const w = want(defs, f, c.right, env);
      const hit = Array.isArray(v) ? v.includes(w) : typeof v === "string" && typeof w === "string" ? normalise(v).includes(normalise(w)) : false;
      return c.op === "contains" ? hit : !hit;
    }
    case "contains_any": case "contains_all": {
      const ws = c.right.map((x) => want(defs, f, x, env));
      const have = Array.isArray(v) ? v : [];
      return c.op === "contains_any" ? ws.some((x) => have.includes(x)) : ws.every((x) => have.includes(x));
    }
    default: return undefined;
  }
}

/** The first matching rule per target (the row, each column). */
export function tintsOf(defs: ObjectTypeDef, rules: readonly ColourRule[], row: RecordRow, env: EvalEnv): Tints {
  const out: Tints = { row: null, cells: new Map() };
  for (const r of rules) {
    const target = r.target ?? null;
    if (target === null ? out.row : out.cells.has(target)) continue;
    if (evaluate(defs, r.when, row, env) !== true) continue;
    const t = { colour: r.colour, name: r.name ?? null };
    if (target === null) out.row = t; else out.cells.set(target, t);
  }
  return out;
}

/** The panel warns about each. */
export function unusableRules(defs: ObjectTypeDef, rules: readonly ColourRule[]): number[] {
  const probe = { id: "", workspaceId: "", boardId: "", objectTypeId: defs.id, parentId: null, depth: 0, number: 0, displayId: "", title: "", clientAccountId: null,
    values: {}, version: 1, archivedAt: null, createdBy: "", createdAt: new Date(0), updatedBy: "", updatedAt: new Date(0) } satisfies RecordRow;
  return rules.flatMap((r, i) => (evaluate(defs, r.when, probe, { me: "", today: "2000-01-01", now: new Date(0) }) === undefined
    || (r.target && r.target !== "title" && !defs.fields.some((f) => f.key === r.target && !f.archivedAt)) ? [i] : []));
}
