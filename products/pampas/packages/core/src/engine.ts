// Pure, deterministic. Imports nothing. No Date/Intl/Math.random/locale APIs.
import type { FormDefinition, Answers, AnswerValue, Condition, ConditionGroup, Operator, Action } from "./schema";

export interface EvalContext { now: string; currentPageId: string; hidden: Record<string, string> }
// `path`: the pages a respondent reaches from the first page by following each page's next
// page, in order. It never depends on ctx.currentPageId, so the server (which evaluates with
// the last page current) and the browser agree on which pages were skipped.
export interface EvalResult { visible: Set<string>; required: Set<string>; variables: Record<string, number | string | null>; nextPageId: string | null; path: string[] }

export function normaliseText(s: string): string { return s.trim().normalize("NFC").toLowerCase(); }

export function isEmpty(v: AnswerValue | undefined): boolean {
  if (v === undefined || v === null) return true;
  // "other:" is the select/multi_select "Other" option with no text typed yet — not a real answer.
  if (typeof v === "string") return v.trim() === "" || v === "other:";
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.keys(v).length === 0;
  return false;
}

// null/undefined/boolean/empty-string never coerce to a number (Number(null) === 0 and
// Number("") === 0 are traps: they'd silently resurrect a propagated null into 0).
function num(v: unknown): number | null {
  if (v === null || v === undefined || typeof v === "boolean") return null;
  if (typeof v === "string" && v.trim() === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}
// A phone answer is `{ e164, country }`: text operators compare its E.164 number, as piping prints it.
function txt(v: unknown): string | null {
  if (v !== null && typeof v === "object" && !Array.isArray(v) && typeof (v as { e164?: unknown }).e164 === "string") return normaliseText((v as { e164: string }).e164);
  if (v === undefined || v === null || typeof v === "object") return null;
  return normaliseText(String(v));
}
function arr(v: unknown): string[] | null { return Array.isArray(v) ? v.map(String) : null; }

function compare(op: Operator, actual: AnswerValue | undefined, expected: unknown): boolean {
  const empty = isEmpty(actual);
  if (op === "is_empty") return empty;
  if (op === "is_not_empty") return !empty;
  if (empty) return false;
  switch (op) {
    case "is": { if (typeof actual === "boolean" || typeof expected === "boolean") return actual === expected; const a = txt(actual), e = txt(expected); return a !== null && a === e; }
    case "is_not": { if (typeof actual === "boolean" || typeof expected === "boolean") return actual !== expected; const a = txt(actual), e = txt(expected); return a !== null && a !== e; }
    case "contains": { const a = txt(actual), e = txt(expected); return a !== null && e !== null && a.includes(e); }
    case "not_contains": { const a = txt(actual), e = txt(expected); return a !== null && e !== null && !a.includes(e); }
    case "starts_with": { const a = txt(actual), e = txt(expected); return a !== null && e !== null && a.startsWith(e); }
    case "gt": case "gte": case "lt": case "lte": {
      const a = num(actual), e = num(expected); if (a === null || e === null) return false;
      return op === "gt" ? a > e : op === "gte" ? a >= e : op === "lt" ? a < e : a <= e;
    }
    case "before": case "after": {
      const a = typeof actual === "string" ? actual : null, e = typeof expected === "string" ? expected : null;
      if (!a || !e) return false; return op === "before" ? a < e : a > e;
    }
    case "includes": { const a = arr(actual); return a !== null && a.includes(String(expected)); }
    case "includes_any": { const a = arr(actual), e = arr(expected); return a !== null && e !== null && e.some((x) => a.includes(x)); }
    case "includes_all": { const a = arr(actual), e = arr(expected); return a !== null && e !== null && e.every((x) => a.includes(x)); }
  }
  return false;
}

type Vars = Record<string, number | string | null>;
type Calc = Extract<Action, { action: "calculate" }>;

function holds(g: ConditionGroup | Condition, answers: Answers, visible: Set<string>, vars: Vars, ctx: EvalContext): boolean {
  if ("operator" in g) {
    const i = g.source.indexOf(":"); const kind = g.source.slice(0, i), ref = g.source.slice(i + 1);
    let actual: AnswerValue | undefined;
    if (kind === "field") actual = visible.has(ref) ? answers[ref] : undefined;   // hidden-source rule (spec §5)
    else if (kind === "variable") actual = vars[ref] as AnswerValue;
    else actual = ctx.hidden[ref];
    return compare(g.operator, actual, g.value);
  }
  return "all" in g ? g.all.every((c) => holds(c, answers, visible, vars, ctx)) : g.any.some((c) => holds(c, answers, visible, vars, ctx));
}

// `visible` here is the same current-pass snapshot passed to holds() — a `{ field }`
// operand over a field that isn't visible this pass reads as absent (hidden-source rule
// parity: the server never receives hidden answers, so client-side calc must not either).
function applyCalc(vars: Vars, a: Calc, answers: Answers, visible: Set<string>): void {
  const operand = "literal" in a.operand ? a.operand.literal
    : "field" in a.operand ? (visible.has(a.operand.field) ? answers[a.operand.field] : undefined)
    : vars[a.operand.variable];
  if (a.op === "set") { vars[a.variable] = typeof operand === "number" || typeof operand === "string" ? operand : operand === null || operand === undefined ? null : String(operand); return; }
  const x = num(vars[a.variable]), y = num(operand);
  if (x === null || y === null) { vars[a.variable] = null; return; }
  vars[a.variable] = a.op === "add" ? x + y : a.op === "subtract" ? x - y : a.op === "multiply" ? x * y : y === 0 ? null : x / y;
}

export function evaluate(d: FormDefinition, answers: Answers, ctx: EvalContext): EvalResult {
  const defaults = () => new Set(d.fields.filter((f) => !f.hiddenByDefault).map((f) => f.id));
  const pageIndex = new Map(d.pages.map((p, i) => [p.id, i] as const));
  // The page after page i: the first matching jump that lands AFTER page i (a jump to page i
  // itself or back would trap the respondent, since the rule still matches there), else the
  // next page in order.
  const nextFrom = (i: number, jumps: string[]): number | null => {
    for (const id of jumps) { const j = pageIndex.get(id); if (j !== undefined && j > i) return j; }
    return i + 1 < d.pages.length ? i + 1 : null;
  };
  // Every step moves forward, so the walk ends within pages.length steps.
  const pathOf = (jumps: string[]): string[] => {
    const ids: string[] = [];
    for (let i = d.pages.length > 0 ? 0 : null; i !== null; i = nextFrom(i, jumps)) ids.push(d.pages[i].id);
    return ids;
  };
  let visible = defaults();
  let required = new Set<string>();
  let vars: Vars = {};
  let jumps: string[] = [];
  const maxPasses = d.fields.length > 0 ? d.fields.length : 1;   // at most one pass per field; minimum 1 pass
  for (let pass = 0; pass < maxPasses; pass++) {
    const nextVisible = defaults();
    const nextRequired = new Set(d.fields.filter((f) => f.required).map((f) => f.id));
    const nextVars: Vars = Object.fromEntries(d.variables.map((v) => [v.name, v.initial]));
    const nextJumps: string[] = [];
    for (const rule of d.logic) {
      if (!holds(rule.when, answers, visible, nextVars, ctx)) continue;
      for (const a of rule.then) {
        if (a.action === "show") nextVisible.add(a.fieldId);
        else if (a.action === "hide") nextVisible.delete(a.fieldId);
        else if (a.action === "require") nextRequired.add(a.fieldId);
        else if (a.action === "jump") nextJumps.push(a.pageId);
        else applyCalc(nextVars, a, answers, visible);
      }
    }
    // A field on a page the respondent jumps over is not visible (so not required, and its
    // retained answer reads as empty in the next pass, as for any hidden field).
    if (nextJumps.length > 0) {
      const reached = new Set(pathOf(nextJumps));
      for (const f of d.fields) if (!reached.has(f.pageId)) nextVisible.delete(f.id);
    }
    const same = nextVisible.size === visible.size && [...nextVisible].every((id) => visible.has(id));
    visible = nextVisible; required = nextRequired; vars = nextVars; jumps = nextJumps;
    if (same && pass > 0) break;
  }
  for (const id of [...required]) if (!visible.has(id)) required.delete(id);
  const pageIdx = pageIndex.get(ctx.currentPageId);
  const next = pageIdx === undefined ? null : nextFrom(pageIdx, jumps);
  const nextPageId = pageIdx === undefined ? jumps[0] ?? null : next === null ? null : d.pages[next].id;
  return { visible, required, variables: vars, nextPageId, path: pathOf(jumps) };
}
