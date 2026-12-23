import { sql } from "drizzle-orm";
import { isSystem, type Actor } from "@/lib/access/actor";
import { isMachineChannel, requireCapability } from "@/lib/access/capabilities";
import { loadAccessScope } from "@/lib/access/boards";
import { newId } from "@/lib/ids";
import { one, rows, type Tx } from "@/lib/db/tx";
import { loadTypeDefs } from "../defs";
import { DomainError, notFound } from "../errors";
import { fieldType, specFor } from "../fields/registry";
import { cantGroup, compileContextFor } from "../query/list";
import { resolveOperand, validateCondition } from "../query/compile";
import type { Operand, SortSpec } from "../query/ast";
import type { BoardRow, FieldDef, FieldTypeKey, Id, ObjectTypeDef } from "../types";
import { isChipColour } from "../fields/colours";
import { COLOUR_RULE_NAME_MAX, MAX_WIDTH, MIN_WIDTH, SUMMARY_KINDS, summaryFits, type ColourRule, type SummaryKind } from "./types";
import { FORM_FIELD_TYPES, VIEW_ATTR_COLUMNS, VIEW_KIND_MESSAGE, VIEW_KINDS, type BoardView, type ChartMeasure, type CoverFit, type FormSettings, type GallerySettings, type ViewDefinition, type ViewKind } from "./types";
import { CALENDAR_MODES, COLOUR_BY_TYPES, COLOURED_KINDS, FORM_HELP_MAX, FORM_LABEL_MAX, MAX_SUB_COLUMNS, SAME_DAY_MILESTONE, TIMELINE_GROUP_TYPES, TIMELINE_ZOOMS, type CalendarMode, type TimelineZoomSetting } from "./types";

import { assertRedirectAllowed, formLogic } from "./form-rules";

/**
 * Metadata APPLIERS: change sets call them inside the apply transaction. Each takes the workspace config
 * lock and bumps `config_revision`.
 */

const KEY_RE = /^[a-z][a-z0-9_]{0,62}$/;
const invalid = (m: string, d?: Record<string, unknown>) => new DomainError("validation", m, d);
const MAX_SORTS = 5;
export const MAX_COLUMNS = 60;

function requireViewAdmin(actor: Actor): void {
  if (isSystem(actor)) return;
  requireCapability(actor, "config.approve");
}

async function lockWorkspace(tx: Tx, workspaceId: Id): Promise<void> {
  const w = await one<{ id: Id }>(tx, sql`SELECT id FROM workspace WHERE id = ${workspaceId} FOR NO KEY UPDATE`);
  if (!w) throw notFound("workspace");
  await tx.execute(sql`UPDATE workspace SET config_revision = config_revision + 1 WHERE id = ${workspaceId}`);
}

/** Else not_found, never forbidden. */
async function readableBoard(tx: Tx, actor: Actor, keyOrId: string): Promise<BoardRow> {
  const scope = await loadAccessScope(tx, actor);
  for (const b of scope.boards.values())
    if ((b.key === keyOrId || b.id === keyOrId) && scope.grants.has(b.id)) return b;
  throw notFound("board");
}

/** One value per record, held in a column. */
export function isGroupable(defs: ObjectTypeDef, operand: Operand): boolean {
  if ("attr" in operand) return ["created_by", "updated_by", "board"].includes(operand.attr);
  const f = defs.fields.find((x) => x.key === operand.field && !x.archivedAt);
  if (!f || !f.columnName) return false;
  const kind = specFor(f).kind;
  return kind !== "daterange" && kind !== "json" && f.type !== "long_text";
}

/** In STORED form (filter stage/choice references as ids). Throws `validation`. */
export async function validateViewDefinition(tx: Tx, actor: Actor, defs: ObjectTypeDef, kind: ViewKind, raw: unknown,
  /** `previous`: a form's redirect it already had isn't checked again. */
  previous?: ViewDefinition | null): Promise<ViewDefinition> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid("A view definition must be an object.");
  const d = raw as Partial<ViewDefinition>;
  const scope = await loadAccessScope(tx, actor);
  const cc = await compileContextFor(tx, scope, defs);
  const filter = d.filter ? validateCondition(d.filter, defs, "state", cc.lookup) : null;

  const sort: SortSpec[] = [];
  for (const s of d.sort ?? []) {
    if (!s || typeof s !== "object" || (s.dir !== "asc" && s.dir !== "desc")) throw invalid("Each sort needs an operand and a direction.");
    const info = resolveOperand(defs, s.operand);
    if (info.field && !specFor(info.field).sortable) throw invalid(`${info.field.name} can't be sorted.`);
    sort.push({ operand: s.operand, dir: s.dir });
  }
  if (sort.length > MAX_SORTS) throw invalid(`A view sorts by at most ${MAX_SORTS} things.`);

  const groupBy = d.groupBy ?? null;
  if (groupBy) {
    resolveOperand(defs, groupBy);
    if (!isGroupable(defs, groupBy)) {
      const f = "field" in groupBy ? defs.fields.find((x) => x.key === groupBy.field && !x.archivedAt) : undefined;
      throw f ? cantGroup(f) : invalid("That can't be used to group.");
    }
  }

  const columns: string[] = [];
  for (const c of d.columns ?? []) {
    if (typeof c !== "string") throw invalid("Columns are field keys.");
    const ok = (VIEW_ATTR_COLUMNS as readonly string[]).includes(c) || defs.fields.some((f) => f.key === c && !f.archivedAt);
    if (!ok) throw invalid(`"${c}" isn't a field of ${defs.name}.`);
    if (!columns.includes(c)) columns.push(c);
  }
  if (columns.length > MAX_COLUMNS) throw invalid(`A view shows at most ${MAX_COLUMNS} columns.`);

  let kanban: ViewDefinition["kanban"];
  if (kind === "kanban") {
    const key = d.kanban?.statusField;
    const f = defs.fields.find((x) => x.key === key && x.type === "status" && !x.archivedAt);
    if (!f) throw invalid("A kanban view needs a status field to lay out by.");
    const cover = coverSettings(defs, d.kanban?.coverField, d.kanban?.fit);
    const hidden = hiddenStages(defs, f, d.kanban?.hidden);
    // No cover keys without a cover.
    kanban = { statusField: f.key, ...(cover.coverField ? { coverField: cover.coverField, fit: cover.fit } : {}), ...(hidden.length ? { hidden } : {}) };
    // Lanes by the column field itself would be one card per lane row.
    if (groupBy && "field" in groupBy && groupBy.field === f.key) throw invalid("Swimlanes need a different field from the columns.");
  }
  const out: ViewDefinition = { filter, sort, groupBy, columns, ...(kanban ? { kanban } : {}), ...kindSettings(defs, kind, d) };
  // Table only; dropped otherwise.
  if (kind === "table") {
    const named = (k: string) => (VIEW_ATTR_COLUMNS as readonly string[]).includes(k) || defs.fields.some((f) => f.key === k && !f.archivedAt);
    if (d.widths !== undefined) {
      if (!d.widths || typeof d.widths !== "object" || Array.isArray(d.widths)) throw invalid("Column widths are a map of column to pixels.");
      const widths: Record<string, number> = {};
      for (const [k, w] of Object.entries(d.widths)) {
        if (!named(k)) continue; // A column archived since: its width goes quietly
        if (!Number.isInteger(w) || w < MIN_WIDTH || w > MAX_WIDTH) throw invalid(`A column is ${MIN_WIDTH}–${MAX_WIDTH} px wide.`);
        widths[k] = w;
      }
      if (Object.keys(widths).length) out.widths = widths;
    }
    if (d.summaries !== undefined) {
      if (!d.summaries || typeof d.summaries !== "object" || Array.isArray(d.summaries)) throw invalid("Group footers are a map of column to figure.");
      const summaries: Record<string, SummaryKind> = {};
      for (const [k, v] of Object.entries(d.summaries)) {
        if (!(SUMMARY_KINDS as readonly string[]).includes(v)) throw invalid(`"${String(v)}" isn't a footer figure.`);
        const f = defs.fields.find((x) => x.key === k && !x.archivedAt);
        if (!f) continue;
        if (!summaryFits(f, v)) throw invalid(`${f.name} can't show ${v === "distribution" ? "a label split" : v === "span" ? "a date span" : `a ${v}`}.`);
        summaries[k] = v;
      }
      if (Object.keys(summaries).length) out.summaries = summaries;
    }
    if (d.colouring !== undefined) {
      if (!Array.isArray(d.colouring) || d.colouring.length > 10) throw invalid("Row colouring is at most 10 rules.");
      out.colouring = d.colouring.flatMap((r): ColourRule[] => {
        if (!r || typeof r !== "object" || !isChipColour((r as ColourRule).colour)) throw invalid("Each colouring rule needs a palette colour.");
        const { name, target } = r as ColourRule;
        if (name !== undefined && (typeof name !== "string" || name.trim().length > COLOUR_RULE_NAME_MAX)) throw invalid(`A colouring rule's name is at most ${COLOUR_RULE_NAME_MAX} characters.`);
        if (target !== undefined && (typeof target !== "string" || !named(target))) return []; // A cell rule on a column archived since goes, as its width does
        return [{
          when: validateCondition((r as ColourRule).when, defs, "state", cc.lookup), colour: (r as ColourRule).colour,
          ...(name?.trim() ? { name: name.trim() } : {}), ...(target ? { target } : {}),
        }];
      });
      if (!out.colouring.length) delete out.colouring;
    }
    // Keys on the sub-item's type, checked as each row is drawn.
    if (d.subColumns !== undefined) {
      if (!Array.isArray(d.subColumns) || d.subColumns.length > MAX_SUB_COLUMNS || d.subColumns.some((k) => typeof k !== "string" || !KEY_RE.test(k)))
        throw invalid(`Sub-item columns are up to ${MAX_SUB_COLUMNS} field keys.`);
      out.subColumns = [...new Set(d.subColumns)];
    }
  }
  // Each kind keeps only its own settings block, and optional settings only when set.
  if (kind === "calendar") {
    const mode = d.calendar?.mode;
    if (mode !== undefined && !CALENDAR_MODES.includes(mode as CalendarMode)) throw invalid("A calendar opens on the month, the week or the list.");
    out.calendar = { ...datedSettings(defs, d.calendar, "A calendar"), ...(mode ? { mode } : {}) };
  }
  if (kind === "timeline") {
    const dated = datedSettings(defs, d.timeline, "A timeline");
    const zoom = d.timeline?.zoom;
    if (zoom !== undefined && !TIMELINE_ZOOMS.includes(zoom as TimelineZoomSetting)) throw invalid("A timeline opens on days, weeks or months.");
    const group = settingField(defs, d.timeline?.groupBy, TIMELINE_GROUP_TYPES, "A timeline groups its bars by a status, a dropdown, a person, a team or a tick box.");
    const milestone = d.timeline?.milestone;
    if (milestone !== undefined && milestone !== SAME_DAY_MILESTONE && live(defs, milestone)?.type !== "checkbox")
      throw invalid("Milestones are the records with a tick box ticked, or the ones that start and end on one day.");
    out.timeline = {
      ...dated, dependencyField: dependencySetting(defs, d.timeline?.dependencyField), ...(group !== undefined ? { groupBy: group } : {}), ...(zoom ? { zoom } : {}),
      ...(milestone !== undefined ? { milestone } : {}),
    };
  }
  if (COLOURED_KINDS.includes(kind) && d.colourBy !== undefined) {
    const by = settingField(defs, d.colourBy, COLOUR_BY_TYPES, "Colour comes from a status or a dropdown field.");
    if (by !== undefined) out.colourBy = by;
  }
  if (kind === "chart") out.chart = chartSettings(defs, d.chart, groupBy);
  if (kind === "form") out.form = formSettings(defs, d.form);
  // A new or changed redirect must be on the workspace's list of sites.
  if (out.form?.redirect && out.form.redirect !== previous?.form?.redirect) await assertRedirectAllowed(tx, actor.principal.workspaceId, out.form.redirect);
  return out;
}

const live = (defs: ObjectTypeDef, key: unknown) =>
  typeof key === "string" ? defs.fields.find((x) => x.key === key && !x.archivedAt) : undefined;
const DATED = ["date", "datetime", "date_range"];

function datedSettings(defs: ObjectTypeDef, raw: { startField?: unknown; endField?: unknown } | undefined, what: string): { startField: string; endField: string | null } {
  const start = live(defs, raw?.startField);
  if (!start || !DATED.includes(start.type)) throw invalid(`${what} view needs a date, date and time, or date range field.`);
  if (raw?.endField === null || raw?.endField === undefined || raw.endField === "") return { startField: start.key, endField: null };
  const end = live(defs, raw.endField);
  if (!end || end.key === start.key || start.type === "date_range" || end.type !== start.type)
    throw invalid(`The end field must be another ${start.type === "datetime" ? "date and time" : "date"} field (a date range already has its end).`);
  return { startField: start.key, endField: end.key };
}

function dependencySetting(defs: ObjectTypeDef, raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const f = live(defs, raw);
  if (!f || (f.type !== "link" && f.type !== "dependency") || f.options.inverseOf || f.options.targetObjectTypeId !== defs.id)
    throw invalid("Dependencies come from a link or dependency field to the same kind of record.");
  return f.key;
}

function chartSettings(defs: ObjectTypeDef, raw: { type?: unknown; measure?: unknown } | undefined, groupBy: Operand | null): NonNullable<ViewDefinition["chart"]> {
  const type = raw?.type;
  if (type !== "bar" && type !== "line" && type !== "pie") throw invalid("A chart is a bar, line or pie chart.");
  if (!groupBy) throw invalid("A chart needs something to group by.");
  const m = (raw?.measure ?? { agg: "count" }) as { agg?: unknown; field?: unknown };
  let measure: ChartMeasure;
  if (m.agg === "count") measure = { agg: "count" };
  else if (m.agg === "sum" || m.agg === "avg" || m.agg === "min" || m.agg === "max") {
    const f = live(defs, m.field);
    const kind = f ? specFor(f).kind : null; // A calculated number counts (masked when read)
    if (!f || !f.columnName || (kind !== "number" && kind !== "integer")) throw invalid("A chart adds up a number field.");
    measure = { agg: m.agg, field: f.key };
  } else throw invalid("A chart counts records or adds up a number field.");
  return { type, measure };
}

const text = (v: unknown, fallback: string, max: number, what: string): string => {
  const t = typeof v === "string" ? v.trim() : "";
  if (t.length > max) throw invalid(`The form's ${what} is at most ${max} characters.`);
  return t || fallback;
};

/**
 * Undefined stays undefined (the default), null is "none", and a field archived since goes quietly back to
 * the default; any other key is refused.
 */
function settingField(defs: ObjectTypeDef, raw: unknown, types: readonly string[], message: string): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || raw === "") return null;
  const f = defs.fields.find((x) => x.key === raw);
  if (f?.archivedAt) return undefined;
  if (!f || !types.includes(f.type)) throw invalid(message);
  return f.key;
}

/** One archived since goes quietly. */
function hiddenStages(defs: ObjectTypeDef, field: FieldDef, raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 200) throw invalid("Hidden columns are a list of stage keys.");
  const stages = defs.stages.get(field.id) ?? [];
  const out: string[] = [];
  for (const k of raw) {
    const s = stages.find((x) => x.key === k);
    if (!s) throw invalid(`"${String(k)}" isn't a stage of ${field.name}.`);
    if (!s.archivedAt && !out.includes(s.key)) out.push(s.key);
  }
  if (out.length && stages.filter((s) => !s.archivedAt).every((s) => out.includes(s.key))) throw invalid("A kanban needs at least one column to show.");
  return out;
}

const formWords = (raw: unknown, keys: readonly string[], max: number, what: string): Record<string, string> | undefined => {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw invalid(`A form's ${what} are a map of question to words.`);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "string") throw invalid(`A form's ${what} are words.`);
    const t = v.trim();
    if (t.length > max) throw invalid(`A question's ${what === "labels" ? "wording" : "help"} is at most ${max} characters.`);
    if (t && keys.includes(k)) out[k] = t; // A question since taken off the form drops its words
  }
  return Object.keys(out).length ? out : undefined;
};

function formSettings(defs: ObjectTypeDef, raw: Partial<FormSettings> | undefined): FormSettings {
  const fields: string[] = [];
  for (const k of raw?.fields ?? []) {
    const f = live(defs, k);
    if (!f) throw invalid(`"${String(k)}" isn't a field of ${defs.name}.`);
    if (!(FORM_FIELD_TYPES as readonly string[]).includes(f.type)) throw invalid(`${f.name} can't be asked on a form.`);
    if (!fields.includes(f.key)) fields.push(f.key);
  }
  if (fields.length > 40) throw invalid("A form asks at most 40 questions.");
  // It would refuse every submission.
  const missing = defs.fields.filter((f) => f.required && !f.archivedAt && fieldType(f.type).storage !== "none"
    && (f.defaultValue === null || f.defaultValue === undefined) && !fields.includes(f.key));
  if (missing.length) throw invalid(`The form must ask for ${missing.map((f) => f.name).join(", ")}: ${missing.length === 1 ? "it is" : "they are"} required.`);
  const labels = formWords(raw?.labels, fields, FORM_LABEL_MAX, "labels");
  const help = formWords(raw?.help, ["title", ...fields], FORM_HELP_MAX, "help");
  return {
    fields,
    heading: text(raw?.heading, `New ${defs.name.toLowerCase()}`, 200, "heading"),
    intro: text(raw?.intro, "", 2000, "introduction"),
    titleLabel: text(raw?.titleLabel, "Title", 200, "title question"),
    submitLabel: text(raw?.submitLabel, "Submit", 60, "button label"),
    thanks: text(raw?.thanks, "Thanks, that's been sent.", 500, "thank-you message"),
    ...(labels ? { labels } : {}), ...(help ? { help } : {}),
    ...formLogic(defs, fields, raw),
  };
}

function kindSettings(defs: ObjectTypeDef, kind: ViewKind, d: Partial<ViewDefinition>): Partial<ViewDefinition> {
  const pick = (key: unknown, types: FieldTypeKey[], what: string, optional = false) => {
    if (optional && (key === undefined || key === null)) return undefined;
    // A backlink (inverseOf) holds no edges of its own, so it can't be written by a move.
    const f = defs.fields.find((x) => x.key === key && !x.archivedAt && types.includes(x.type) && !x.options.inverseOf);
    if (!f) throw invalid(what);
    return f.key;
  };
  if (kind === "workload") {
    const w = d.workload ?? ({} as NonNullable<ViewDefinition["workload"]>);
    return { workload: {
      personField: pick(w.personField, ["person", "people"], "A workload view needs a person field to assign effort to.")!,
      dateField: pick(w.dateField, ["date", "date_range", "datetime"], "A workload view needs a date, date range or date-and-time field.")!,
      effortField: pick(w.effortField, ["number", "duration"], "A workload view needs a number (hours) or duration field for the effort.")!,
    } };
  }
  if (kind === "gallery") {
    const g = (d.gallery ?? {}) as Partial<GallerySettings>;
    const size = g.size ?? "m";
    if (size !== "s" && size !== "m" && size !== "l") throw invalid("A gallery's cards are small, medium or large.");
    return { gallery: { ...coverSettings(defs, g.coverField, g.fit), size } };
  }
  if (kind === "dispatch") {
    const x = d.dispatch ?? ({} as NonNullable<ViewDefinition["dispatch"]>);
    const rowField = pick(x.rowField, ["person", "people", "link"], "A dispatch board needs a person or link field for its rows.")!;
    const startField = pick(x.startField, ["datetime", "date", "date_range"], "A dispatch board needs a date-and-time, date or date range field to schedule by.")!;
    const durationField = pick(x.durationField, ["duration", "number"], "A dispatch board's duration must be a duration or number field.", true);
    return { dispatch: { rowField, startField, ...(durationField ? { durationField } : {}) } };
  }
  return {};
}

/** Null or absent: no cover. Cropped by default. */
function coverSettings(defs: ObjectTypeDef, field: unknown, fit: unknown): { coverField: string | null; fit: CoverFit } {
  if (fit !== undefined && fit !== "crop" && fit !== "fit") throw invalid("A cover is cropped to fit or shown whole.");
  const how = (fit as CoverFit | undefined) ?? "crop";
  if (field === undefined || field === null || field === "") return { coverField: null, fit: how };
  const f = live(defs, field);
  if (!f || f.type !== "file") throw invalid("A cover comes from a files field.");
  return { coverField: f.key, fit: how };
}

/** The map view was removed: a view stored as one is drawn as a table. */
export function drawnAs(kind: string, definition: ViewDefinition): { kind: ViewKind; definition: ViewDefinition } {
  if (kind !== "map") return { kind: kind as ViewKind, definition };
  const { map: _map, ...rest } = definition as ViewDefinition & { map?: unknown };
  return { kind: "table", definition: rest };
}

function viewFrom(r: Record<string, unknown>): BoardView {
  return {
    id: r.id as Id, boardId: r.board_id as Id, key: r.key as string, name: r.name as string,
    ...drawnAs(r.kind as string, r.definition as ViewDefinition), position: Number(r.position),
    personal: r.owner_id != null, locked: r.locked_at != null,
  };
}

/**
 * Shared views by position, then the actor's OWN personal views; nobody else's is ever returned. Readers
 * only (not_found otherwise).
 */
export async function listViews(tx: Tx, actor: Actor, board: string): Promise<BoardView[]> {
  const b = await readableBoard(tx, actor, board);
  const me = isSystem(actor) ? null : actor.principal.id;
  const r = await rows<Record<string, unknown>>(tx, sql`
    SELECT * FROM board_view
    WHERE board_id = ${b.id} AND archived_at IS NULL AND (owner_id IS NULL OR owner_id = ${me})
    ORDER BY owner_id IS NOT NULL, position, key`);
  return r.map(viewFrom);
}

export interface ViewInput {
  board: string;
  key: string;
  name: string;
  kind: ViewKind;
  definition: unknown;
  position?: number;
}

export async function createView(tx: Tx, actor: Actor, input: ViewInput): Promise<BoardView> {
  requireViewAdmin(actor);
  const b = await readableBoard(tx, actor, input.board);
  if (!KEY_RE.test(input.key ?? "")) throw invalid("A view key must start with a letter and use a–z, 0–9 and _.");
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 200) throw invalid("A view needs a name (up to 200 characters).");
  if (!VIEW_KINDS.includes(input.kind)) throw invalid(VIEW_KIND_MESSAGE);
  await lockWorkspace(tx, b.workspaceId);
  const defs = await loadTypeDefs(tx, b.objectTypeId);
  const definition = await validateViewDefinition(tx, actor, defs, input.kind, input.definition);
  if (await one(tx, sql`SELECT 1 FROM board_view WHERE board_id = ${b.id} AND key = ${input.key} AND owner_id IS NULL`))
    throw invalid(`This board already has a view "${input.key}".`);
  const position = input.position ?? Number((await one<{ p: number }>(tx, sql`
    SELECT COALESCE(max(position) + 1, 0)::int AS p FROM board_view WHERE board_id = ${b.id} AND owner_id IS NULL`))!.p);
  const row = await one<Record<string, unknown>>(tx, sql`
    INSERT INTO board_view (id, workspace_id, board_id, key, name, kind, definition, position, created_by)
    VALUES (${newId()}, ${b.workspaceId}, ${b.id}, ${input.key}, ${name}, ${input.kind}, ${JSON.stringify(definition)}::jsonb,
            ${position}, ${isSystem(actor) ? null : actor.principal.id})
    RETURNING *`);
  return viewFrom(row!);
}

export async function updateView(tx: Tx, actor: Actor, input: { board: string; key: string; set: { name?: string; definition?: unknown; position?: number } }): Promise<BoardView> {
  requireViewAdmin(actor);
  const b = await readableBoard(tx, actor, input.board);
  await lockWorkspace(tx, b.workspaceId);
  const cur = await one<Record<string, unknown>>(tx, sql`
    SELECT * FROM board_view WHERE board_id = ${b.id} AND key = ${input.key} AND owner_id IS NULL FOR NO KEY UPDATE`);
  if (!cur) throw notFound("view");
  const view = viewFrom(cur);
  if (input.set.definition !== undefined) assertMayChangeDefinition(actor, b, view);
  let name = view.name;
  if (input.set.name !== undefined) {
    name = String(input.set.name).trim();
    if (!name || name.length > 200) throw invalid("A view needs a name (up to 200 characters).");
  }
  const definition = input.set.definition !== undefined
    ? await validateViewDefinition(tx, actor, await loadTypeDefs(tx, b.objectTypeId), view.kind, input.set.definition, view.definition)
    : view.definition;
  const position = input.set.position ?? view.position;
  const row = await one<Record<string, unknown>>(tx, sql`
    UPDATE board_view SET name = ${name}, definition = ${JSON.stringify(definition)}::jsonb, position = ${position}, updated_at = now()
    WHERE id = ${view.id} RETURNING *`);
  return viewFrom(row!);
}

/**
 * The board's owner or a workspace admin. The System actor is not a person: callers pass the PROPOSER
 * there.
 */
export function mayOverrideViewLock(actor: Actor, board: { ownerId: Id }): boolean {
  if (isSystem(actor)) return true;
  const p = actor.principal;
  if (p.deactivatedAt) return false;
  return p.id === board.ownerId || (p.kind === "member" && p.role === "admin");
}

export function viewLocked(key: string): DomainError {
  return new DomainError("forbidden", `The view "${key}" is locked: only the board's owner or a manager can change its filter, sort, grouping or columns.`, { code: "view_locked" });
}

export function assertMayChangeDefinition(actor: Actor, board: { ownerId: Id }, view: { key: string; locked: boolean }): void {
  if (view.locked && !mayOverrideViewLock(actor, board)) throw viewLocked(view.key);
}

/** Never a read-only credential. */
function requirePersonalViewWriter(actor: Actor): void {
  if (isSystem(actor) || actor.scope === "read" || actor.principal.deactivatedAt)
    throw new DomainError("forbidden", "Only a person can keep personal views.");
}

async function ownPersonalView(tx: Tx, actor: Actor, boardId: Id, key: string, lock = false): Promise<Record<string, unknown>> {
  const r = await one<Record<string, unknown>>(tx, sql`
    SELECT * FROM board_view WHERE board_id = ${boardId} AND key = ${key} AND owner_id = ${actor.principal.id}
    ${lock ? sql`FOR NO KEY UPDATE` : sql``}`);
  // Exactly like a missing one.
  if (!r) throw notFound("view");
  return r;
}

const personalKey = () => `p_${newId().replace(/-/g, "").slice(0, 12)}`;

/** Any reader of the board, no approval. Not configuration: no config lock and no `config_revision` bump. */
export async function createPersonalView(tx: Tx, actor: Actor, input: { board: string; name: string; kind: ViewKind; definition: unknown }): Promise<BoardView> {
  requirePersonalViewWriter(actor);
  const b = await readableBoard(tx, actor, input.board);
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 200) throw invalid("A view needs a name (up to 200 characters).");
  if (!VIEW_KINDS.includes(input.kind)) throw invalid(VIEW_KIND_MESSAGE);
  const defs = await loadTypeDefs(tx, b.objectTypeId);
  const definition = await validateViewDefinition(tx, actor, defs, input.kind, input.definition);
  const position = Number((await one<{ p: number }>(tx, sql`
    SELECT COALESCE(max(position) + 1, 0)::int AS p FROM board_view WHERE board_id = ${b.id} AND owner_id = ${actor.principal.id}`))!.p);
  const row = await one<Record<string, unknown>>(tx, sql`
    INSERT INTO board_view (id, workspace_id, board_id, key, name, kind, definition, position, created_by, owner_id)
    VALUES (${newId()}, ${b.workspaceId}, ${b.id}, ${personalKey()}, ${name}, ${input.kind}, ${JSON.stringify(definition)}::jsonb,
            ${position}, ${actor.principal.id}, ${actor.principal.id})
    RETURNING *`);
  return viewFrom(row!);
}

export async function updatePersonalView(tx: Tx, actor: Actor, input: { board: string; key: string; set: { name?: string; definition?: unknown } }): Promise<BoardView> {
  requirePersonalViewWriter(actor);
  const b = await readableBoard(tx, actor, input.board);
  const view = viewFrom(await ownPersonalView(tx, actor, b.id, input.key, true));
  let name = view.name;
  if (input.set.name !== undefined) {
    name = String(input.set.name).trim();
    if (!name || name.length > 200) throw invalid("A view needs a name (up to 200 characters).");
  }
  const definition = input.set.definition !== undefined
    ? await validateViewDefinition(tx, actor, await loadTypeDefs(tx, b.objectTypeId), view.kind, input.set.definition, view.definition)
    : view.definition;
  const row = await one<Record<string, unknown>>(tx, sql`
    UPDATE board_view SET name = ${name}, definition = ${JSON.stringify(definition)}::jsonb, updated_at = now()
    WHERE id = ${view.id} RETURNING *`);
  return viewFrom(row!);
}

/** Archives it. */
export async function archivePersonalView(tx: Tx, actor: Actor, input: { board: string; key: string }): Promise<void> {
  requirePersonalViewWriter(actor);
  const b = await readableBoard(tx, actor, input.board);
  const view = await ownPersonalView(tx, actor, b.id, input.key, true);
  await tx.execute(sql`UPDATE board_view SET archived_at = now(), updated_at = now() WHERE id = ${view.id as Id}`);
}

/**
 * The board's owner or an admin, from a person. Takes the workspace config lock so it orders against a
 * change set's apply, which re-checks the lock under it. It isn't configuration, so it bumps nothing.
 */
export async function setViewLocked(tx: Tx, actor: Actor, input: { board: string; key: string; locked: boolean }): Promise<BoardView> {
  const b = await readableBoard(tx, actor, input.board);
  if (isSystem(actor) || isMachineChannel(actor.channel) || !mayOverrideViewLock(actor, b))
    throw new DomainError("forbidden", "Only the board's owner or a manager can lock or unlock a view.");
  const w = await one<{ id: Id }>(tx, sql`SELECT id FROM workspace WHERE id = ${b.workspaceId} FOR NO KEY UPDATE`);
  if (!w) throw notFound("workspace");
  const row = await one<Record<string, unknown>>(tx, sql`
    UPDATE board_view SET locked_at = ${input.locked ? sql`now()` : sql`NULL`}, locked_by = ${input.locked ? actor.principal.id : null}, updated_at = now()
    WHERE board_id = ${b.id} AND key = ${input.key} AND owner_id IS NULL AND archived_at IS NULL RETURNING *`);
  if (!row) throw notFound("view");
  return viewFrom(row);
}
