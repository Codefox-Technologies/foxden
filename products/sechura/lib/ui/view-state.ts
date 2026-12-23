import type { Attr, Condition, Operand, SortSpec } from "@/lib/core/query/ast";
import type { ViewDefinition } from "@/lib/core/views/types";

/**
 * The view state in the URL, so a link reproduces what its sender saw. A missing param means "the saved
 * view's value"; `~` means "none".
 * f = base64url(JSON Condition), s = <operandKey>.<asc|desc>,…, g = operandKey, q = search text, c = shown
 * columns
 * Operand keys: `f.<fieldKey>` / `a.<attr>`.
 */
export interface ViewState { filter: Condition | null; sort: SortSpec[]; groupBy: Operand | null; search: string;
  /** Card fields in a kanban; absent = the saved view's. */
  columns?: string[] }
export type Params = Record<string, string | string[] | undefined>;

const NONE = "~";
const ATTRS: readonly Attr[] = ["title", "number", "board", "created_at", "updated_at", "created_by", "updated_by", "parent", "archived", "client_account"];
const KEY = /^[a-z][a-z0-9_]{0,62}$/;

export const operandKey = (o: Operand): string => ("field" in o ? `f.${o.field}` : `a.${o.attr}`);
export function operandFrom(k: string): Operand | null {
  if (k.startsWith("f.") && KEY.test(k.slice(2))) return { field: k.slice(2) };
  if (k.startsWith("a.") && (ATTRS as readonly string[]).includes(k.slice(2))) return { attr: k.slice(2) as Attr };
  return null;
}

function b64u(text: string): string {
  let bin = "";
  for (const byte of new TextEncoder().encode(text)) bin += String.fromCharCode(byte);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function unb64u(text: string): string {
  const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function parseSort(raw: string): SortSpec[] | null {
  const out: SortSpec[] = [];
  for (const part of raw.split(",")) {
    const dot = part.lastIndexOf(".");
    if (dot < 0) return null;
    const dir = part.slice(dot + 1);
    const operand = operandFrom(part.slice(0, dot));
    if (!operand || (dir !== "asc" && dir !== "desc")) return null;
    out.push({ operand, dir });
  }
  return out.length ? out : null;
}

/**
 * Shape only: a URL is untrusted input, and whether the fields exist is the server's check
 * (board-data.ts).
 */
export function decodeViewState(params: Params, saved: ViewDefinition): { state: ViewState; malformed: boolean } {
  let malformed = false;
  let filter = saved.filter;
  let sort = saved.sort;
  let groupBy = saved.groupBy;

  const f = one(params.f);
  if (f === NONE) filter = null;
  else if (f !== undefined) {
    try {
      const parsed: unknown = JSON.parse(unb64u(f));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) filter = parsed as Condition;
      else malformed = true;
    } catch {
      malformed = true;
    }
  }
  const s = one(params.s);
  if (s === NONE) sort = [];
  else if (s !== undefined) {
    const parsed = parseSort(s);
    if (parsed) sort = parsed;
    else malformed = true;
  }
  const g = one(params.g);
  if (g === NONE) groupBy = null;
  else if (g !== undefined) {
    const parsed = operandFrom(g);
    if (parsed) groupBy = parsed;
    else malformed = true;
  }
  let columns: string[] | undefined;
  const c = one(params.c);
  if (c !== undefined) {
    const keys = c.split(",").filter((k) => KEY.test(k));
    if (keys.length && keys.length <= 200) columns = [...new Set(keys)];
    else malformed = true;
  }
  return { state: { filter, sort, groupBy, search: (one(params.q) ?? "").slice(0, 200), ...(columns ? { columns } : {}) }, malformed };
}

export function encodeViewState(state: ViewState, saved: ViewDefinition, extra: Record<string, string> = {}): string {
  const p = new URLSearchParams(extra);
  if (!same(state.filter, saved.filter)) p.set("f", state.filter ? b64u(JSON.stringify(state.filter)) : NONE);
  if (!same(state.sort, saved.sort)) p.set("s", state.sort.length ? state.sort.map((x) => `${operandKey(x.operand)}.${x.dir}`).join(",") : NONE);
  if (!same(state.groupBy, saved.groupBy)) p.set("g", state.groupBy ? operandKey(state.groupBy) : NONE);
  if (state.columns && !same(state.columns, saved.columns)) p.set("c", state.columns.join(","));
  if (state.search) p.set("q", state.search);
  return p.toString();
}

/**
 * For a write that runs on all of a view: spelled out, a saved view changed since can't widen what the
 * person confirmed.
 */
export function pinnedParams(state: ViewState, saved: ViewDefinition, extra: Record<string, string> = {}): Record<string, string> {
  const p = Object.fromEntries(new URLSearchParams(encodeViewState(state, saved, extra)));
  p.f = state.filter ? b64u(JSON.stringify(state.filter)) : NONE;
  p.s = state.sort.length ? state.sort.map((x) => `${operandKey(x.operand)}.${x.dir}`).join(",") : NONE;
  p.g = state.groupBy ? operandKey(state.groupBy) : NONE;
  delete p.c; // The columns shown don't change which records a write reaches
  return p;
}

export const isDirty = (state: ViewState, saved: ViewDefinition): boolean =>
  !same(state.filter, saved.filter) || !same(state.sort, saved.sort) || !same(state.groupBy, saved.groupBy) || (!!state.columns && !same(state.columns, saved.columns));

export const definitionFrom = (state: ViewState, saved: ViewDefinition): ViewDefinition =>
  ({ ...saved, filter: state.filter, sort: state.sort, groupBy: state.groupBy, columns: state.columns ?? saved.columns });
