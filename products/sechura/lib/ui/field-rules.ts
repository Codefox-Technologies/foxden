import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, readableBoardByKey, type AccessScope } from "@/lib/access/boards";
import { subjectRefs } from "@/lib/access/rules/apply";
import { loadTypeDefs } from "@/lib/core/defs";
import { notFound } from "@/lib/core/errors";
import { rows, type Tx } from "@/lib/db/tx";
import { columnRuleKey, type ColumnPermissionState, type Who } from "./column-permissions";
import { fieldsReadBy } from "@/lib/access/rules/decide";
import type { Condition, Operand } from "@/lib/core/query/ast";
import type { TypeDefsLookup } from "@/lib/core/query/compile";
import type { ObjectTypeDef } from "@/lib/core/types";
import { colourFieldOf, timelineGroupOf, type BoardView, type ColourRule, type ViewDefinition } from "@/lib/core/views/types";

/**
 * A saved view as one reader may use it. What it SHOWS is narrowed: a hidden column, footer, width or
 * colour rule is left out. What DECIDES its records (filter, sort, grouping, layout fields) can't be
 * narrowed without answering a question about the hidden field, so a view that reads one isn't shown at
 * all; the page falls back and says why.
 */
export const HIDDEN_VIEW_NOTICE = "That view sorts, filters or lays out by a column you can't see, so another view is shown.";

const hiddenKeysOf = (scope: AccessScope, defs: ObjectTypeDef) => new Set(defs.fields.filter((f) => scope.rules.hidden.has(f.id)).map((f) => f.key));
const opKey = (o: Operand | null | undefined): string | null => (o && "field" in o ? o.field : null);

/** Whether the view's records or layout depend on a field hidden from the reader. */
export function viewReadsHidden(scope: AccessScope, defs: ObjectTypeDef, lookup: TypeDefsLookup, d: ViewDefinition): boolean {
  if (!scope.rules.hidden.size) return false;
  const hidden = hiddenKeysOf(scope, defs);
  if (d.filter && fieldsReadBy(d.filter as Condition, defs, lookup).some((f) => scope.rules.hidden.has(f.id))) return true;
  const keys = [
    ...(d.sort ?? []).map((s) => opKey(s.operand)), opKey(d.groupBy),
    d.kanban?.statusField, d.calendar?.startField, d.calendar?.endField, d.timeline?.startField, d.timeline?.endField, d.timeline?.dependencyField,
    d.workload?.personField, d.workload?.dateField, d.workload?.effortField,
    d.dispatch?.rowField, d.dispatch?.startField, d.dispatch?.durationField, d.chart?.measure && "field" in d.chart.measure ? (d.chart.measure as { field?: string }).field : null,
  ];
  return keys.some((k) => !!k && hidden.has(k));
}

/** Only what the view merely SHOWS. */
export function viewForReader(scope: AccessScope, defs: ObjectTypeDef, lookup: TypeDefsLookup, v: BoardView): BoardView {
  if (!scope.rules.hidden.size && !scope.rules.readOnly.size) return v;
  const hidden = hiddenKeysOf(scope, defs);
  const blocked = new Set(defs.fields.filter((f) => scope.rules.hidden.has(f.id) || scope.rules.readOnly.has(f.id)).map((f) => f.key));
  const d = v.definition;
  // A dependent question cannot be drawn if the reader could not see or answer its source.
  for (const k of d.form?.fields ?? []) {
    const condition = d.form?.conditions?.[k];
    if (condition && blocked.has(condition.field)) blocked.add(k);
  }
  const visible = <T,>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([k]) => !blocked.has(k)));
  const drop = <T,>(r: Record<string, T> | undefined) => (r ? Object.fromEntries(Object.entries(r).filter(([k]) => !hidden.has(k))) : r);
  const hiddenField = (f: { key: string } | null) => !!f && hidden.has(f.key);
  const definition: ViewDefinition = {
    ...d,
    columns: d.columns.filter((k) => !hidden.has(k)),
    ...(d.widths ? { widths: drop(d.widths) } : {}),
    ...(d.summaries ? { summaries: drop(d.summaries) } : {}),
    ...(d.colouring ? { colouring: d.colouring.filter((r) => !(r.target && hidden.has(r.target)) && !fieldsReadBy(r.when, defs, lookup).some((f) => scope.rules.hidden.has(f.id))) } : {}),
    // A hidden question's own wording and help too.
    ...(d.form ? { form: { ...d.form, fields: d.form.fields.filter((k) => !blocked.has(k)),
      ...(d.form.labels ? { labels: visible(d.form.labels) } : {}), ...(d.form.help ? { help: visible(d.form.help) } : {}),
      ...(d.form.required ? { required: d.form.required.filter((k) => !blocked.has(k)) } : {}),
      ...(d.form.hidden ? { hidden: d.form.hidden.filter((k) => !blocked.has(k)) } : {}),
      ...(d.form.conditions ? { conditions: visible(d.form.conditions) } : {}) } } : {}),
    ...(d.kanban?.coverField && hidden.has(d.kanban.coverField) ? { kanban: { ...d.kanban, coverField: undefined } } : {}),
    ...(d.gallery?.coverField && hidden.has(d.gallery.coverField) ? { gallery: { ...d.gallery, coverField: null } } : {}),
    // Shown as none.
    ...(hiddenField(colourFieldOf(defs, d)) ? { colourBy: null } : {}),
    ...(d.timeline && hiddenField(timelineGroupOf(defs, d)) ? { timeline: { ...d.timeline, groupBy: null } } : {}),
  };
  return { ...v, definition };
}

/**
 * For a save: what was narrowed away for the reader is put back from `stored`, so their change never
 * removes settings they couldn't see.
 */
export function keepHidden(scope: AccessScope, defs: ObjectTypeDef, lookup: TypeDefsLookup, stored: ViewDefinition, next: ViewDefinition): ViewDefinition {
  if (!scope.rules.hidden.size && !scope.rules.readOnly.size) return next;
  if (!next || typeof next !== "object" || !Array.isArray(next.columns) || !stored || !Array.isArray(stored.columns)) return next;
  const hidden = hiddenKeysOf(scope, defs);
  const blocked = new Set(defs.fields.filter((f) => scope.rules.hidden.has(f.id) || scope.rules.readOnly.has(f.id)).map((f) => f.key));
  const hiddenField = (f: { key: string } | null) => !!f && hidden.has(f.key);
  // Each back after the entry it followed (or first).
  const restore = (was: readonly string[], now: readonly string[], gone: (k: string) => boolean): string[] => {
    const out = [...now];
    for (const [i, k] of was.entries()) {
      if (!gone(k) || out.includes(k)) continue;
      const prev = was.slice(0, i).reverse().find((p) => out.includes(p));
      out.splice(prev === undefined ? 0 : out.indexOf(prev) + 1, 0, k);
    }
    return out;
  };
  const pick = <T,>(was: Record<string, T> | undefined, now: Record<string, T> | undefined): Record<string, T> | undefined => {
    const kept = Object.entries(was ?? {}).filter(([k]) => hidden.has(k));
    return kept.length ? { ...now, ...Object.fromEntries(kept) } : now;
  };
  const unseen = (r: ColourRule) => (!!r.target && hidden.has(r.target)) || fieldsReadBy(r.when, defs, lookup).some((f) => scope.rules.hidden.has(f.id));
  const out: ViewDefinition = { ...next, columns: restore(stored.columns, next.columns, (k) => hidden.has(k)) };
  const widths = pick(stored.widths, next.widths), summaries = pick(stored.summaries, next.summaries);
  if (widths) out.widths = widths;
  if (summaries) out.summaries = summaries;
  if (stored.colouring?.some(unseen)) {
    const rules = [...(next.colouring ?? [])];
    for (const [i, r] of stored.colouring.entries()) if (unseen(r)) rules.splice(Math.min(i, rules.length), 0, r);
    out.colouring = rules;
  }
  if (stored.form && next.form) {
    for (const k of stored.form.fields) {
      const condition = stored.form.conditions?.[k];
      if (condition && blocked.has(condition.field)) blocked.add(k);
    }
    const restoreWords = <T,>(was: Record<string, T> | undefined, now: Record<string, T> | undefined) => {
      const kept = Object.entries(was ?? {}).filter(([k]) => blocked.has(k));
      return kept.length ? { ...now, ...Object.fromEntries(kept) } : now;
    };
    const labels = restoreWords(stored.form.labels, next.form.labels), help = restoreWords(stored.form.help, next.form.help);
    const conditions = restoreWords(stored.form.conditions, next.form.conditions);
    const required = restore(stored.form.required ?? [], next.form.required ?? [], (k) => blocked.has(k));
    const invisible = restore(stored.form.hidden ?? [], next.form.hidden ?? [], (k) => blocked.has(k));
    out.form = { ...next.form, fields: restore(stored.form.fields, next.form.fields, (k) => blocked.has(k)),
      ...(labels ? { labels } : {}), ...(help ? { help } : {}), ...(conditions ? { conditions } : {}),
      ...(required.length ? { required } : {}), ...(invisible.length ? { hidden: invisible } : {}) };
  }
  if (stored.kanban?.coverField && hidden.has(stored.kanban.coverField) && next.kanban && !next.kanban.coverField)
    out.kanban = { ...next.kanban, coverField: stored.kanban.coverField, ...(stored.kanban.fit ? { fit: stored.kanban.fit } : {}) };
  if (stored.gallery?.coverField && hidden.has(stored.gallery.coverField) && next.gallery && !next.gallery.coverField)
    out.gallery = { ...next.gallery, coverField: stored.gallery.coverField };
  if (hiddenField(colourFieldOf(defs, stored)) && next.colourBy === null) {
    if (stored.colourBy === undefined) delete out.colourBy; else out.colourBy = stored.colourBy;
  }
  if (stored.timeline && hiddenField(timelineGroupOf(defs, stored)) && next.timeline && next.timeline.groupBy === null) {
    const { groupBy: _none, ...rest } = next.timeline;
    out.timeline = stored.timeline.groupBy === undefined ? rest : { ...rest, groupBy: stored.timeline.groupBy };
  }
  return out;
}

/**
 * Rules it doesn't manage are named only. The column must be one the person can see on a board they can
 * read.
 */
export async function loadColumnPermissions(tx: Tx, actor: Actor, boardKey: string, fieldKey: string): Promise<ColumnPermissionState> {
  const scope = await loadAccessScope(tx, actor);
  const board = readableBoardByKey(scope, boardKey);
  if (!board) throw notFound("board");
  const defs = await loadTypeDefs(tx, board.objectTypeId);
  const field = defs.fields.find((f) => f.key === fieldKey && !f.archivedAt && !scope.rules.hidden.has(f.id));
  if (!field) throw notFound("column");
  const rules = await rows<{ key: string; effect: string; applies_to: string[] | null; except_subjects: string[]; archived: boolean }>(tx, sql`
    SELECT key, effect, applies_to, except_subjects, archived_at IS NOT NULL AS archived FROM access_rule
    WHERE workspace_id = ${actor.principal.workspaceId} AND kind = 'field' AND field_id = ${field.id}`);
  const managed = (which: "view" | "edit") => rules.find((r) => r.key === columnRuleKey(field.id, which));
  const whoOf = async (r: (typeof rules)[number] | undefined): Promise<Who> =>
    r && !r.archived ? (await subjectRefs(tx, r.except_subjects)).filter((s) => s !== "admins") : null;
  const view = managed("view"), edit = managed("edit");
  const bundles = await rows<{ key: string; name: string }>(tx, sql`
    SELECT key, name FROM role_bundle WHERE workspace_id = ${actor.principal.workspaceId} AND archived_at IS NULL ORDER BY lower(name)`);
  return {
    field: field.key, name: field.name, view: await whoOf(view), edit: await whoOf(edit),
    viewRule: { exists: !!view, live: !!view && !view.archived }, editRule: { exists: !!edit, live: !!edit && !edit.archived },
    others: rules.filter((r) => !r.archived && r !== view && r !== edit).map((r) => `${r.key} (${r.effect === "hidden" ? "hides it" : "makes it read-only"} for some people)`),
    bundles,
  };
}
