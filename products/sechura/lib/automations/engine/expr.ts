/**
 * Template expressions in action values.
 * {{ path }}: record.<field key>, record.title, .number, .id, .display_id, item.<…>, row.<…>,
 * trigger.kind, run.id, today, now, step.<name>.<key>
 * {{ path ± N unit }}: d (days), bd (business days, Mon-Fri), w, h, m
 * A string that is exactly one placeholder yields the value itself (typed); text around placeholders
 * interpolates their display form. Unknown paths are an error, never an empty string: a typo must fail the
 * action, not write a blank.
 */

export interface ExprScope {
  /** Values by path head: flat objects, read by key. A kept step output is the head `step.<name>`. */
  objects: Record<string, Record<string, unknown> | undefined>;
  /** Display form of a value at a path (labels for stages and choices), when it differs. */
  display?: (head: string, key: string, value: unknown) => string | undefined;
  today: string; // YYYY-MM-DD, workspace timezone
  now: Date;
}

export class ExprError extends Error {
  constructor(message: string) { super(message); this.name = "ExprError"; }
}

const PLACEHOLDER = /\{\{\s*([^}]*?)\s*\}\}/g;
const WHOLE = /^\{\{\s*([^}]*?)\s*\}\}$/;
const TERM = /^((?:step\.[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*)|[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?)\s*(?:([+-])\s*(\d{1,5})\s*(bd|d|w|h|m))?$/;

/** A path's head and key: `record.due` → [record, due]; `step.erp.no` → [step.erp, no]. */
export function splitPath(path: string): [string, string | undefined] {
  const parts = path.split(".");
  if (parts[0] === "step" && parts.length === 3) return [`step.${parts[1]}`, parts[2]];
  return [parts[0]!, parts[1]];
}

export function isTemplate(v: unknown): v is string {
  return typeof v === "string" && v.includes("{{");
}

export function templatePaths(v: string): string[] {
  const out: string[] = [];
  for (const m of v.matchAll(PLACEHOLDER)) {
    const t = TERM.exec(m[1]!.trim());
    if (!t) throw new ExprError(`"{{${m[1]}}}" isn't an expression.`);
    out.push(t[1]!);
  }
  return out;
}

export function evaluate(v: unknown, scope: ExprScope): unknown {
  if (!isTemplate(v)) return v;
  const whole = WHOLE.exec(v);
  if (whole && !v.slice(2, -2).includes("{{")) return term(whole[1]!, scope).value;
  return v.replace(PLACEHOLDER, (_, inner: string) => {
    const r = term(inner, scope);
    if (r.value === null || r.value === undefined) return "";
    return r.display ?? (Array.isArray(r.value) ? r.value.join(", ") : String(r.value));
  });
}

function term(inner: string, scope: ExprScope): { value: unknown; display?: string } {
  const t = TERM.exec(inner.trim());
  if (!t) throw new ExprError(`"{{${inner}}}" isn't an expression.`);
  const [, path, sign, amount, unit] = t;
  let value = read(path!, scope);
  const [head, key] = splitPath(path!);
  const display = key !== undefined ? scope.display?.(head, key, value) : undefined;
  if (!sign) return { value, display };
  if (value === null || value === undefined) return { value: null };
  value = shift(value, sign === "-" ? -Number(amount) : Number(amount), unit as Unit);
  return { value };
}

function read(path: string, scope: ExprScope): unknown {
  if (path === "today") return scope.today;
  if (path === "now") return scope.now.toISOString();
  const [head, key] = splitPath(path);
  const obj = scope.objects[head];
  if (!obj || key === undefined) throw new ExprError(`"${path}" isn't available here.`);
  // Own keys only: outside data (an event's keys, a webhook response) never reaches `constructor` & co.
  if (!Object.hasOwn(obj, key)) throw new ExprError(`"${path}" isn't a value of ${head}.`);
  return obj[key];
}

type Unit = "bd" | "d" | "w" | "h" | "m";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function shift(value: unknown, n: number, unit: Unit): string {
  if (typeof value !== "string") throw new ExprError("Only dates and times can be shifted.");
  if (DATE_RE.test(value)) {
    if (unit === "h" || unit === "m") throw new ExprError("A date moves in days, business days or weeks.");
    const d = new Date(`${value}T00:00:00Z`);
    if (unit === "bd") return iso(addBusinessDays(d, n));
    d.setUTCDate(d.getUTCDate() + n * (unit === "w" ? 7 : 1));
    return iso(d);
  }
  const t = new Date(value);
  if (Number.isNaN(t.getTime())) throw new ExprError("Only dates and times can be shifted.");
  if (unit === "bd") return addBusinessDays(t, n).toISOString();
  const ms = { d: 86_400_000, w: 7 * 86_400_000, h: 3_600_000, m: 60_000 }[unit];
  return new Date(t.getTime() + n * ms).toISOString();
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Monday to Friday, no holidays. */
export function addBusinessDays(from: Date, n: number): Date {
  const d = new Date(from.getTime());
  const step = n < 0 ? -1 : 1;
  let left = Math.abs(n);
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + step);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return d;
}
