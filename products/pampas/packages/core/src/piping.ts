import type { Answers, Field } from "./schema";
export interface PipingScope { answers: Answers; fieldsByKey: Map<string, Field>; variables: Record<string, unknown>; hidden: Record<string, string> }
const TOKEN = /@\{(field|var|hidden)\.([a-z][a-z0-9_]*)(?:\|([^}]*))?\}/g;
function display(f: Field | undefined, v: unknown): string {
  if (v === undefined || v === null) return "";
  if (Array.isArray(v)) return v.map((x) => display(f, x)).join(", ");
  if (f?.options && typeof v === "string") { const o = f.options.find((o) => o.id === v); if (o) return o.label; if (v.startsWith("other:")) return v.slice(6); }
  if (typeof v === "object") { const o = v as Record<string, unknown>; if (typeof o.e164 === "string") return o.e164; return Object.values(o).filter(Boolean).map(String).join(", "); }
  return String(v);
}
export function resolvePiping(text: string, s: PipingScope): string {
  return text.replace(TOKEN, (_m, kind: string, name: string, fallback?: string) => {
    let out = "";
    if (kind === "field") { const f = s.fieldsByKey.get(name); out = f ? display(f, s.answers[f.id]) : ""; }
    else if (kind === "var") { const x = s.variables[name]; out = x === undefined || x === null ? "" : String(x); }
    else out = s.hidden[name] ?? "";
    return out === "" ? (fallback ?? "") : out;
  });
}
