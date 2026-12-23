import { aiInputsOf, refsOf } from "@/lib/core/computed/graph";
import { isComputed } from "@/lib/core/fields/registry";
import type { Condition, Operand } from "@/lib/core/query/ast";
import type { BoardRow, FieldDef, FieldTypeKey, ObjectTypeDef } from "@/lib/core/types";
import type { ViewDefinition, ViewKind } from "@/lib/core/views/types";
import type { Actor } from "@/lib/access/actor";
import { capabilitiesOf } from "@/lib/access/capabilities";

/** Pure. The scope (./scope.ts) and the commands (./links.ts) both judge by it. */

export const PUBLIC_VIEW_KINDS: readonly ViewKind[] = ["table", "kanban"];

/**
 * Never links and dependencies (other boards), files and signatures, buttons and time tracking. People,
 * person and team show a NAME only.
 */
const PLAIN: ReadonlySet<FieldTypeKey> = new Set<FieldTypeKey>([
  "text", "long_text", "email", "phone", "url", "number", "currency", "percent", "duration", "rating",
  "status", "select", "multi_select", "tags", "checkbox", "date", "datetime", "date_range",
  "person", "people", "team", "location", "time", "country", "colour", "world_clock", "vote",
]);

/** Computed ones are then judged per value. */
export const publicFieldAllowed = (f: FieldDef): boolean => !f.archivedAt && (PLAIN.has(f.type) || isComputed(f));

/**
 * A calculated field reading the title or number records no source FIELD for them, so the per-value check
 * can't see it: a view that hides the title (or the ID) doesn't show a calculation over it, nor a lookup
 * of linked titles, and no view shows a rollup of logged time.
 */
function readsHiddenAttr(f: FieldDef, columns: string[]): boolean {
  // Hours logged records no source field either, and time tracking is never shown.
  if (f.type === "rollup" && (f.options.via === "self" || f.options.sourceField === "$time")) return true;
  if (f.type === "lookup" || f.type === "rollup") return f.options.sourceField === "title" && !columns.includes("title");
  // It records no source field for the title either.
  if (f.type === "ai") return aiInputsOf(f.options).includes("title") && !columns.includes("title");
  if (f.type !== "formula") return false;
  const refs = refsOf(f.options);
  return (refs.includes("title") && !columns.includes("title")) || (refs.includes("number") && !columns.includes("number"));
}

export interface PublicColumns {
  /** In order with the fields (`attr:` keys). */
  order: Array<{ attr: "number" | "title" | "created_at" | "updated_at" } | { field: FieldDef }>;
  fields: FieldDef[];
  titleShown: boolean;
  /** When the view is a kanban. */
  statusField: FieldDef | null;
}

/** `hidden`: fields a field rule hides from the link's confirmer, whose rules cap it. */
export function publicColumns(defs: ObjectTypeDef, kind: ViewKind, d: ViewDefinition, hidden: ReadonlyMap<string, string> = new Map()): PublicColumns {
  const order: PublicColumns["order"] = [];
  const fields: FieldDef[] = [];
  for (const key of d.columns) {
    if (key === "number" || key === "title" || key === "created_at" || key === "updated_at") { order.push({ attr: key }); continue; }
    const f = defs.fields.find((x) => x.key === key);
    if (!f || !publicFieldAllowed(f) || fields.includes(f) || hidden.has(f.id)) continue;
    if (readsHiddenAttr(f, d.columns)) continue;
    order.push({ field: f });
    fields.push(f);
  }
  let statusField: FieldDef | null = null;
  if (kind === "kanban" && d.kanban) {
    statusField = defs.fields.find((x) => x.key === d.kanban!.statusField && !x.archivedAt && x.type === "status" && !hidden.has(x.id)) ?? null;
    if (statusField && !fields.includes(statusField)) fields.push(statusField);
  }
  return { order, fields, titleShown: d.columns.includes("title"), statusField };
}

/**
 * Null when it can. The saved filter, sort and grouping may only name the record's own plain values, and
 * no "me"/"my teams" (a public reader is nobody). A plain field the view hides may still filter it: that
 * is the sharer's choice of rows.
 */
export function definitionProblem(defs: ObjectTypeDef, kind: ViewKind, d: ViewDefinition): string | null {
  if (!PUBLIC_VIEW_KINDS.includes(kind)) return "Only table and kanban views can have a public link.";
  if (kind === "kanban" && !publicColumns(defs, kind, d).statusField) return "This kanban's status field can't be shown publicly.";
  const operand = (o: Operand): string | null => {
    if ("attr" in o) return o.attr === "parent" ? "the parent" : null;
    const f = defs.fields.find((x) => x.key === o.field && !x.archivedAt);
    if (!f) return o.field;
    if (isComputed(f)) return f.name;
    if (f.type === "link" || f.type === "dependency" || f.type === "file" || f.type === "signature") return f.name;
    return null;
  };
  const walk = (c: Condition, depth: number): string | null => {
    if (depth > 6) return "a deeply nested condition";
    if ("all" in c) { for (const x of c.all) { const p = walk(x, depth + 1); if (p) return p; } return null; }
    if ("any" in c) { for (const x of c.any) { const p = walk(x, depth + 1); if (p) return p; } return null; }
    if ("not" in c) return walk(c.not, depth + 1);
    if ("linked" in c) return "linked records";
    if ("event" in c) return "an event";
    const p = operand(c.left);
    if (p) return p;
    const rights = "right" in c ? (Array.isArray(c.right) ? c.right : [c.right]) : [];
    for (const r of rights) if (r && typeof r === "object" && "binding" in r && (r.binding === "me" || r.binding === "my_teams")) return `"${r.binding === "me" ? "me" : "my teams"}"`;
    return null;
  };
  const why = (what: string, where: string) => `A public link can't show this view: its ${where} uses ${what}. Change the view first.`;
  if (d.filter) { const p = walk(d.filter, 0); if (p) return why(p, "filter"); }
  for (const s of d.sort) { const p = operand(s.operand); if (p) return why(p, "sort"); }
  if (d.groupBy) { const p = operand(d.groupBy); if (p) return why(p, "grouping"); }
  return null;
}

/**
 * What the sharer may not see as information: row order or clustering by a hidden column, and people's
 * names. Sharing stays allowed. Record number order is no disclosure.
 */
export function publicDisclosures(defs: ObjectTypeDef, kind: ViewKind, d: ViewDefinition): string[] {
  const cols = publicColumns(defs, kind, d);
  const shown = new Set<string>([...cols.fields.map((f) => f.key), ...cols.order.flatMap((c) => ("attr" in c ? [c.attr] : []))]);
  const ATTR_NAMES: Record<string, string> = { title: "the title", created_at: "the date created", updated_at: "the date updated" };
  const hiddenName = (o: Operand): string | null => {
    if ("attr" in o) return o.attr === "number" || shown.has(o.attr) ? null : (ATTR_NAMES[o.attr] ?? o.attr);
    if (shown.has(o.field)) return null;
    return defs.fields.find((x) => x.key === o.field)?.name ?? o.field;
  };
  const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
  const out: string[] = [];
  const sorted = [...new Set(d.sort.map((s) => hiddenName(s.operand)).filter((x): x is string => !!x))];
  if (sorted.length) out.push(`Sorted by ${list(sorted)}, which this link doesn't show. Visitors still see the rows in that order.`);
  const grouped = d.groupBy ? hiddenName(d.groupBy) : null;
  if (grouped) out.push(`Grouped by ${grouped}, which this link doesn't show. Visitors still see which rows share a value.`);
  const people = cols.fields.filter((f) => f.type === "person" || f.type === "people" || f.type === "team").map((f) => f.name);
  if (people.length) out.push(`Shows people's names (never their emails) in ${list(people)}.`);
  return out;
}

/**
 * The board's owner, or an admin on a board that isn't private; a person, active, in the app. A public
 * link is an export, so someone whose role bundle leaves out `export` or `records.read` can't share, and
 * their existing links stop (`linkState`).
 */
export function maySharePublicly(actor: Actor, board: Pick<BoardRow, "ownerId" | "visibility" | "archivedAt">): boolean {
  const p = actor.principal;
  if (actor.channel !== "ui" || p.kind !== "member" || p.deactivatedAt || board.archivedAt) return false;
  const caps = capabilitiesOf(actor);
  if (!caps.has("export") || !caps.has("records.read")) return false;
  return board.ownerId === p.id || (p.role === "admin" && board.visibility !== "private");
}

/** https://host[:port], or http on localhost. Null when it isn't one. */
export function embedOrigin(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return null;
  if (u.username || u.password || (u.pathname !== "/" && u.pathname !== "") || u.search || u.hash) return null;
  if (!/^[a-z0-9.-]+$/.test(u.hostname) || u.hostname.includes("*")) return null;
  return u.origin;
}
