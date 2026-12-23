import type { Actor } from "@/lib/access/actor";
import { readPreferences } from "@/lib/core/preferences/store";
import { prefKey } from "@/lib/core/preferences/keys";
import { loadAccessScope, readableBoardByKey, type BoardGrant } from "@/lib/access/boards";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { loadTypeDefs } from "@/lib/core/defs";
import { DomainError, isDomainError, notFound } from "@/lib/core/errors";
import { fieldType } from "@/lib/core/fields/registry";
import type { Condition, SortSpec } from "@/lib/core/query/ast";
import { resolveOperand, validateCondition } from "@/lib/core/query/compile";
import { compileContextFor, groupCounts, listRecords, listUpTo, MAX_LIMIT, type ListQuery, type ListResult } from "@/lib/core/query/list";
import type { BoardRow, FieldDef, Id, ObjectTypeDef, RecordRow, StageDef } from "@/lib/core/types";
import { isGroupable, listViews, mayOverrideViewLock, validateViewDefinition } from "@/lib/core/views/commands";
import { VIEW_ATTR_COLUMNS, type BoardView, type ViewDefinition } from "@/lib/core/views/types";
import { listClientAccounts, mayListClientAccounts, clientAccountKeys } from "@/lib/clients/accounts";
import type { Tx } from "@/lib/db/tx";
import { peopleDirectory, teamDirectory, type Person, type TeamRef } from "./directory";
import { stagesOf } from "./filter-facets";
import { decodeViewState, type Params, type ViewState } from "./view-state";
import { loadDispatch, loadWorkload, type DispatchData, type WorkloadData } from "./resource-views";
import { formData, loadCalendar, loadChart, loadTimeline, monthWindow, TIMELINE_CAP, type CalendarData, type ChartData, type FormData, type TimelineData } from "./view-data";
import { todayIn } from "@/lib/core/query/list";
import { formClosedWords, formLinkInfo, formTally } from "./forms";
import { prefillFrom } from "@/lib/core/views/form-logic";
import { formRedirectOrigins } from "@/lib/core/views/form-rules";

/** Never read as a form's answers. */
const BOARD_PARAMS = new Set(["view", "q", "f", "s", "g", "c", "d", "w", "date", "from", "period", "span", "record", "panel", "sub"]);
import { one } from "@/lib/db/tx";
import { loadSections, sectionQuery, type Section } from "./sections";
import type { GroupTail } from "./board-live";
import { childCounts, subBoardsFor } from "./subitems";
import { sql } from "drizzle-orm";
import { ident } from "@/lib/core/ddl/manager";
import { inPlaceAuthority } from "./configure";
import { loadGallery, type GalleryData } from "./gallery";
import { loadLanes, type Lane } from "./swimlanes";
import { coversFor, type Cover } from "./covers";
import { visibleDefs, mayShareWithClient } from "@/lib/access/decision";
import { HIDDEN_VIEW_NOTICE, viewForReader, viewReadsHidden } from "./field-rules";
import { fieldsReadBy } from "@/lib/access/rules/decide";
import { attachLinkCells } from "./link-cells";
import { rolesOf } from "@/lib/core/roles";
import { pampasPeer } from "@/lib/pampas/peer";
import { linkState, loadLinkRow, type LinkState } from "@/lib/public/scope";

/**
 * Read in ONE snapshot through listRecords / groupCounts, so the access predicate is always ANDed in. A
 * URL that no longer fits the board falls back to the saved view with a one-line notice, never a 500.
 */
export const PAGE_SIZE = 100;
export const COLUMN_SIZE = 50;
export const NOTICE = "This link's filter or sort no longer fits the board, so the saved view is shown.";

export interface KanbanColumn { stage: StageDef | null; count: number; rows: RecordRow[]; nextCursor: string | null }
export interface GroupCount { key: unknown; count: number }

export interface BoardPageData {
  board: BoardRow;
  defs: ObjectTypeDef;
  views: BoardView[];
  view: BoardView;
  state: ViewState;
  notice: string | null;
  /** For a colouring rule on "me". */
  me: Id;
  /** By preference key; absent: never set. */
  prefs: Record<string, unknown>;
  people: Person[];
  teams: TeamRef[];
  /** Empty for a reader who may not list them. */
  accounts: Array<{ id: Id; name: string }>;
  /** When this person decides what it sees; else null. */
  client: { id: Id; name: string } | null;
  /** Null for a kanban. */
  table: {
    rows: RecordRow[]; nextCursor: string | null; groups: GroupCount[] | null; total: number;
    /** Each with its own rows, cursor and summary. */
    sections: Section[] | null;
    /** Absent = none. */
    childCounts: Record<Id, number>;
  } | null;
  subBoards: Array<{ key: string; name: string; typeName: string }>;
  kanban: { field: FieldDef; columns: KanbanColumn[]; lanes: Lane[] | null; covers: Record<Id, Cover> } | null;
  gallery: GalleryData | null;
  /** Exactly one of these is set when the view is of that kind. */
  workload: WorkloadData | null;
  dispatch: DispatchData | null;
  /** Null unless the view is that kind. */
  calendar: CalendarData | null;
  timeline: TimelineData | null;
  chart: ChartData | null;
  /** The response count only for whoever may save the view. */
  form: (FormData & { publicToken: string | null; publicEmbed: { origins: string[]; any: boolean } | null;
    responses: { count: number; since: string } | null; redirectOrigins: string[] }) | null;
  /** Absent: this install is not linked to a Pampas. */
  pampasLinked?: boolean;
  /** Their preset allows some edit. */
  canEdit: boolean;
  canCreate: boolean;
  /** And archive or restore records: a role bundle may withhold either. */
  canExport: boolean;
  canArchive: boolean;
  /** An admin, in the app. */
  canSaveView: boolean;
  /** Any reader, as a person in the app. */
  canKeepPersonal: boolean;
  /** The board's owner or an admin. */
  canLockViews: boolean;
  /** `paused`: the view changed since somebody checked the link. */
  publicLink: LinkState | null;
  /** An admin in the app. */
  canApprove: boolean;
  /**
   * `instant`: this person's edits apply at once rather than being proposed (a UI label only: lib/changesets
   * decides); `canPropose`: whether they may send changes at all.
   */
  config: {
    instant: { type: boolean; board: boolean }; canPropose: boolean; description: string | null; ownerName: string;
    /** Names only: the board's readers see this already. */
    members: Array<{ id: Id; name: string; preset: string }>;
  };
}

export async function resolveBoard(tx: Tx, actor: Actor, key: string): Promise<{ board: BoardRow; grant: BoardGrant }> {
  const scope = await loadAccessScope(tx, actor);
  const board = readableBoardByKey(scope, key);
  if (!board || board.archivedAt) throw notFound("board");
  return { board, grant: scope.grants.get(board.id)! };
}

/** For a board with none saved: a table of everything and, when the type has a status field, a kanban. */
export function defaultViews(board: BoardRow, defs: ObjectTypeDef): BoardView[] {
  const live = defs.fields.filter((f) => !f.archivedAt && fieldType(f.type).storage !== "none");
  // Status first, then the short fields; long text lives on the card. Backlinks and dependencies stay on the
  // card: one can fan in to thousands.
  const onCard = (f: FieldDef) => f.type === "long_text" || (fieldType(f.type).storage === "link" && (f.type === "dependency" || !!f.options.inverseOf));
  const shown = [...live.filter((f) => f.type === "status"), ...live.filter((f) => f.type !== "status" && !onCard(f))];
  const columns = ["number", "title", ...shown.slice(0, 8).map((f) => f.key)];
  const out: BoardView[] = [{ id: null, boardId: board.id, key: "all", name: "All records", kind: "table", position: 0, personal: false, locked: false,
    definition: { filter: null, sort: [], groupBy: null, columns } }];
  // The type's role, else its first status field.
  const status = rolesOf(defs).status;
  if (status) out.push({ id: null, boardId: board.id, key: "board", name: "Board", kind: "kanban", position: 1, personal: false, locked: false,
    definition: { filter: null, sort: [], groupBy: null, columns: ["number", "title", ...shown.filter((f) => f !== status).slice(0, 3).map((f) => f.key)], kanban: { statusField: status.key } } });
  const first = (...types: string[]) => live.find((f) => types.includes(f.type) && !f.options.inverseOf);
  const person = first("person", "people");
  const when = first("date_range", "date", "datetime");
  const effort = first("number", "duration");
  // A schedule slot, not a due date: a plain date alone doesn't make a dispatch board.
  const slot = first("datetime") ?? first("date_range");
  const blank = { filter: null, sort: [], groupBy: null, columns: ["number", "title"] };
  if (person && when && effort) out.push({ id: null, boardId: board.id, key: "workload", name: "Workload", kind: "workload", position: out.length, personal: false, locked: false,
    definition: { ...blank, workload: { personField: person.key, dateField: when.key, effortField: effort.key } } });
  const rowField = person ?? first("link");
  if (rowField && slot) out.push({ id: null, boardId: board.id, key: "dispatch", name: "Dispatch", kind: "dispatch", position: out.length, personal: false, locked: false,
    definition: { ...blank, dispatch: { rowField: rowField.key, startField: slot.key, ...(first("duration") ? { durationField: first("duration")!.key } : {}) } } });
  return out;
}

function fits<T>(fn: () => T): boolean {
  try { fn(); return true; } catch (e) { if (isDomainError(e)) return false; throw e; }
}

/** Anything that doesn't validate against the type falls back. */
async function resolveState(tx: Tx, actor: Actor, params: Params, view: BoardView, defs: ObjectTypeDef): Promise<{ state: ViewState; notice: string | null }> {
  const { state, malformed } = decodeViewState(params, view.definition);
  let bad = malformed;
  const scope = await loadAccessScope(tx, actor);
  const cc = await compileContextFor(tx, scope, defs);
  // A field hidden from the reader fits nothing.
  const readsHidden = (c: unknown) => fieldsReadBy(c as Condition, defs, cc.lookup).some((x) => scope.rules.hidden.has(x.id));
  if (state.filter && (!fits(() => validateCondition(state.filter, defs, "state", cc.lookup)) || readsHidden(state.filter))) { bad = true; state.filter = view.definition.filter; }
  const sortOk = (s: SortSpec) => fits(() => { const i = resolveOperand(defs, s.operand, cc); if (i.field && !fieldType(i.field.type).sortable) throw new DomainError("validation", "x"); });
  if (!state.sort.every(sortOk)) { bad = true; state.sort = view.definition.sort; }
  if (state.groupBy && !(fits(() => resolveOperand(defs, state.groupBy!, cc)) && isGroupable(defs, state.groupBy))) { bad = true; state.groupBy = view.definition.groupBy; }
  // An unknown key is dropped.
  if (state.columns) {
    const shown = state.columns.filter((k) => (VIEW_ATTR_COLUMNS as readonly string[]).includes(k) || defs.fields.some((f) => f.key === k && !f.archivedAt && !scope.rules.hidden.has(f.id)));
    if (shown.length !== state.columns.length) { bad = true; state.columns = shown.length ? shown : undefined; }
  }
  return { state, notice: bad ? NOTICE : null };
}

const and = (a: Condition | null, b: Condition): Condition => (a ? { all: [a, b] } : b);

export function tableQuery(board: BoardRow, state: ViewState, cursor?: string | null): ListQuery {
  const sort: SortSpec[] = state.groupBy ? [{ operand: state.groupBy, dir: "asc" }, ...state.sort] : state.sort;
  return { boardIds: [board.id], filter: state.filter, sort, limit: PAGE_SIZE, cursor: cursor ?? null, search: state.search || undefined };
}

export function statusFieldOf(view: BoardView, defs: ObjectTypeDef): FieldDef {
  const f = defs.fields.find((x) => x.key === view.definition.kanban?.statusField && x.type === "status" && !x.archivedAt);
  if (!f) throw new DomainError("validation", `The view "${view.name}" has no status field to lay out by.`);
  return f;
}

/** By the stage's KEY (the boundary form), or "no stage". */
export function columnQuery(board: BoardRow, state: ViewState, fieldKey: string, stage: StageDef | null, cursor?: string | null): ListQuery {
  const left = { field: fieldKey };
  const where: Condition = stage ? { op: "eq", left, right: stage.key } : { op: "is_empty", left };
  return {
    boardIds: [board.id], filter: and(state.filter, where), limit: COLUMN_SIZE, cursor: cursor ?? null, search: state.search || undefined,
    // Without a sort of its own, a column is in the board's manual order.
    sort: state.sort,
  };
}

export async function context(tx: Tx, actor: Actor, key: string, params: Params) {
  const { board, grant } = await resolveBoard(tx, actor, key);
  const defs = await loadTypeDefs(tx, board.objectTypeId);
  const saved = await listViews(tx, actor, board.id);
  // Hidden columns left out; a view whose records or layout depend on a hidden field isn't theirs to use.
  const scope = await loadAccessScope(tx, actor);
  const seen = visibleDefs(scope, defs);
  const { lookup } = await compileContextFor(tx, scope, defs);
  const usable = (v: BoardView) => !viewReadsHidden(scope, defs, lookup, v.definition);
  // Then the viewer's own personal views.
  const shared = saved.filter((v) => !v.personal && usable(v));
  const all = [...(shared.length ? shared : defaultViews(board, seen)), ...saved.filter((v) => v.personal && usable(v))];
  const views = all.map((v) => viewForReader(scope, defs, lookup, v));
  const wanted = Array.isArray(params.view) ? params.view[0] : params.view;
  let view = views.find((v) => v.key === wanted) ?? views[0]!;
  let broken: string | null = wanted && !views.some((v) => v.key === wanted) && saved.some((v) => v.key === wanted) ? HIDDEN_VIEW_NOTICE : null;
  if (view.personal) {
    // A personal view isn't a conversion dependent, so it may no longer fit the type.
    try { await validateViewDefinition(tx, actor, defs, view.kind, view.definition); } catch (e) {
      if (!isDomainError(e)) throw e;
      broken = `Your view "${view.name}" no longer fits the board (a field it uses changed), so the board's first view is shown. Save over it to fix it.`;
      view = views[0]!;
    }
  }
  const r = await resolveState(tx, actor, broken ? {} : params, view, defs);
  return { board, grant, defs, seen, views, view, state: r.state, notice: broken ?? r.notice };
}

async function linkOf(tx: Tx, viewId: Id): Promise<LinkState | null> {
  const r = await one<{ id: Id }>(tx, sql`SELECT id FROM public_link WHERE view_id = ${viewId} AND revoked_at IS NULL`);
  const link = r && (await loadLinkRow(tx, { id: r.id }));
  return link ? (await linkState(tx, link)).state : null;
}

export async function loadBoardPage(tx: Tx, actor: Actor, key: string, params: Params): Promise<BoardPageData> {
  const { board, grant, defs, seen, views, view, state, notice } = await context(tx, actor, key, params);
  let table: BoardPageData["table"] = null;
  let kanban: BoardPageData["kanban"] = null;
  let workload: WorkloadData | null = null;
  let dispatch: DispatchData | null = null;
  let calendar: CalendarData | null = null, timeline: TimelineData | null = null, chart: ChartData | null = null;
  let form: BoardPageData["form"] = null;
  let gallery: GalleryData | null = null;

  if (view.kind === "workload") workload = await loadWorkload(tx, actor, board, defs, view, state, params);
  else if (view.kind === "dispatch") dispatch = await loadDispatch(tx, actor, board, defs, view, state, params);
  else if (view.kind === "calendar") {
    const d = Array.isArray(params.d) ? params.d[0] : params.d;
    const ws = await one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${board.workspaceId}`);
    const day = d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) ? d : todayIn(ws?.timezone ?? "Europe/London");
    const { from, to } = monthWindow(day);
    calendar = await loadCalendar(tx, actor, board, defs, view, state, from, to);
  } else if (view.kind === "timeline") {
    timeline = await loadTimeline(tx, actor, board, defs, view, state);
  } else if (view.kind === "chart") {
    chart = await loadChart(tx, actor, board, defs, view, state);
  } else if (view.kind === "form") {
    const fd = formData(defs, view);
    const link = view.id ? await formLinkInfo(tx, actor, board.key, view.key) : null;
    const tally = view.id && actor.channel === "ui" && capabilitiesOf(actor).has("config.propose") ? await formTally(tx, view.id) : null;
    // Never from the board's own parameters.
    const answers = Object.fromEntries(Object.entries(params).filter(([k]) => !BOARD_PARAMS.has(k)));
    form = {
      ...fd, prefill: prefillFrom(fd, answers), closed: await formClosedWords(tx, view, fd.settings, board.workspaceId),
      publicToken: link?.token ?? null, publicEmbed: link ? { origins: link.embedOrigins, any: link.embedAny } : null,
      responses: tally && { count: tally.responses, since: tally.since }, redirectOrigins: await formRedirectOrigins(tx, board.workspaceId),
    };
  } else if (view.kind === "gallery") {
    gallery = await loadGallery(tx, actor, board, defs, view, state);
  } else if (view.kind === "table") {
    const q = tableQuery(board, state);
    if (state.groupBy) {
      const sections = await loadSections(tx, actor, board, defs, state, state.columns ?? view.definition.columns, q, view.definition.summaries, { emptyLabels: true });
      const rowsShown = sections.flatMap((s) => s.rows);
      table = {
        rows: rowsShown, nextCursor: null, sections, groups: sections.map((s) => ({ key: s.key, count: s.count })),
        total: sections.reduce((n, s) => n + s.count, 0), childCounts: await childCounts(tx, actor, defs, rowsShown.map((r) => r.id)),
      };
    } else {
      const page = await listRecords(tx, actor, q);
      // One count for the header: by a constant attribute.
      const total = (await groupCounts(tx, actor, q, { attr: "archived" })).reduce((n, g) => n + g.count, 0);
      table = { ...page, groups: null, total, sections: null, childCounts: await childCounts(tx, actor, defs, page.rows.map((r) => r.id)) };
    }
  } else {
    const field = statusFieldOf(view, defs);
    const coverField = view.definition.kanban?.coverField;
    // Lanes by the column's own field would be one stage per lane: shown as the plain board.
    if (state.groupBy && !("field" in state.groupBy && state.groupBy.field === field.key)) {
      const lanes = await loadLanes(tx, actor, board, defs, state, field, view.definition.kanban?.hidden);
      const shown = lanes.flatMap((l) => l.columns.flatMap((c) => c.rows));
      kanban = { field, columns: [], lanes, covers: await coversFor(tx, defs, shown, coverField) };
    } else {
      const base: ListQuery = { boardIds: [board.id], filter: state.filter, search: state.search || undefined };
      // By stage KEY, so columns match counts.
      const counts = new Map((await groupCounts(tx, actor, base, { field: field.key })).map((g) => [g.key ?? null, g.count]));
      const columns: KanbanColumn[] = [];
      // It costs no query.
      const hidden = new Set(view.definition.kanban?.hidden ?? []);
      for (const stage of stagesOf(defs, field).filter((x) => !hidden.has(x.key))) {
        const n = counts.get(stage.key) ?? 0;
        const page: ListResult = n ? await listRecords(tx, actor, columnQuery(board, state, field.key, stage)) : { rows: [], nextCursor: null };
        columns.push({ stage, count: n, ...page });
      }
      const none = counts.get(null) ?? 0;
      if (none > 0) columns.push({ stage: null, count: none, ...(await listRecords(tx, actor, columnQuery(board, state, field.key, null))) });
      kanban = { field, columns, lanes: null, covers: await coversFor(tx, defs, columns.flatMap((c) => c.rows), coverField) };
    }
  }

  // One read per link field for every row this page carries.
  await attachLinkCells(tx, actor, defs, [
    ...(table?.rows ?? []),
    ...(kanban ? [...kanban.columns, ...(kanban.lanes ?? []).flatMap((l) => l.columns)].flatMap((c) => c.rows) : []),
    ...(gallery ? [...gallery.rows, ...(gallery.sections ?? []).flatMap((s) => s.rows)] : []),
  ], shownColumns(view, state));

  return {
    // Every query above ran on the full type.
    board, defs: seen, views, view, state, notice, me: actor.principal.id,
    prefs: await readPreferences(tx, actor, [...(["collapsed", "folded", "widths"] as const).map((f) => prefKey(f, board.key, view.key)), prefKey("phases_hidden", board.key)]),
    people: await peopleDirectory(tx, actor), teams: await teamDirectory(tx, actor),
    accounts: (state.columns ?? view.definition.columns).includes("client_account") && mayListClientAccounts(actor)
      ? (await listClientAccounts(tx, actor, { includeArchived: true })).map((a) => ({ id: a.id, name: a.name })) : [],
    client: board.clientAccountId && mayShareWithClient(await loadAccessScope(tx, actor), board.id) ? { id: board.clientAccountId, name: (await clientAccountKeys(tx, [board.clientAccountId])).get(board.clientAccountId)!.name } : null,
    table, kanban, workload, dispatch, calendar, timeline, chart, form, gallery,
    subBoards: view.kind === "table" && grant.preset !== null && grant.preset !== "view_comment" ? await subBoardsFor(tx, actor, defs, board.key) : [],
    canEdit: grant.preset !== null && grant.preset !== "view_comment",
    canCreate: grant.preset === "edit_all" || grant.preset === "edit_content",
    pampasLinked: !!pampasPeer(),
    canExport: capabilitiesOf(actor).has("export"),
    canArchive: grant.preset === "edit_all" && capabilitiesOf(actor).has("records.archive"),
    // Admins save directly; other members save as a change set the board's owner approves.
    canSaveView: actor.channel === "ui" && capabilitiesOf(actor).has("config.propose"),
    canKeepPersonal: actor.channel === "ui" && actor.scope !== "read",
    canLockViews: actor.channel === "ui" && mayOverrideViewLock(actor, board),
    publicLink: view.id && !view.personal ? await linkOf(tx, view.id) : null,
    canApprove: actor.channel === "ui" && capabilitiesOf(actor).has("config.approve"),
    config: {
      instant: await inPlaceAuthority(tx, actor, board),
      canPropose: actor.channel === "ui" && capabilitiesOf(actor).has("config.propose"),
      ...(await one<{ description: string | null; owner_name: string; members: Array<{ id: Id; name: string; preset: string }> }>(tx, sql`
        SELECT b.description, p.name AS owner_name,
          COALESCE((SELECT json_agg(json_build_object('id', m.id, 'name', m.name, 'preset', bm.preset) ORDER BY lower(m.name))
                    FROM board_member bm JOIN principal m ON m.id = bm.principal_id
                    WHERE bm.board_id = b.id AND m.deactivated_at IS NULL), '[]'::json) AS members
        FROM board b JOIN principal p ON p.id = b.owner_id WHERE b.id = ${board.id}`)
        .then((r) => ({ description: r?.description ?? null, ownerName: r?.owner_name ?? "its owner", members: r?.members ?? [] }))),
    },
  };
}

export async function loadMoreRows(tx: Tx, actor: Actor, key: string, params: Params, cursor: string, want?: number): Promise<ListResult> {
  const { board, defs, view, state } = await context(tx, actor, key, params);
  if (view.kind !== "table") throw new DomainError("validation", "That view isn't a table.");
  return withLinks(tx, actor, defs, view, state, await listOn(tx, actor, tableQuery(board, state, cursor), want));
}

/** The URL's, else the saved ones: the link cells a page carries. */
export const shownColumns = (view: BoardView, state: ViewState): readonly string[] => state.columns ?? view.definition.columns;

export async function withLinks<T extends { rows: RecordRow[] }>(tx: Tx, actor: Actor, defs: ObjectTypeDef, view: BoardView, state: ViewState, page: T): Promise<T> {
  await attachLinkCells(tx, actor, defs, page.rows, shownColumns(view, state));
  return page;
}

/**
 * Asked for after a page of rows lands. The ids come from the browser: a record the viewer can't read has
 * no readable parent in the count, so it simply has none.
 */
export async function loadChildCounts(tx: Tx, actor: Actor, key: string, recordIds: Id[]): Promise<Record<Id, number>> {
  const { board } = await resolveBoard(tx, actor, key);
  return childCounts(tx, actor, await loadTypeDefs(tx, board.objectTypeId), recordIds);
}

/**
 * `groupKey` comes from the browser, so it is only ever a value ANDed with the view's filter and the
 * access predicate.
 */
export async function loadSectionRows(tx: Tx, actor: Actor, key: string, params: Params, groupKey: unknown, cursor: string | null): Promise<ListResult & { childCounts: Record<Id, number> }> {
  const { board, defs, view, state } = await context(tx, actor, key, params);
  if (view.kind !== "table" || !state.groupBy) throw new DomainError("validation", "That view isn't a grouped table.");
  if (groupKey !== null && !["string", "number", "boolean"].includes(typeof groupKey)) throw new DomainError("validation", "That isn't a group of this view.");
  const page = await withLinks(tx, actor, defs, view, state, await listRecords(tx, actor, sectionQuery(board, defs, state, groupKey, cursor)));
  return { ...page, childCounts: await childCounts(tx, actor, defs, page.rows.map((r) => r.id)) };
}

/** `want` of them in one read (absent: `q`'s own one page). */
export async function listOn(tx: Tx, actor: Actor, q: ListQuery, want?: number): Promise<ListResult> {
  if (want === undefined) return listRecords(tx, actor, q);
  return listUpTo(tx, actor, q, want);
}

/** After a re-read (board-live.ts keepLoaded): one request for them all. */
export async function loadSectionTails(tx: Tx, actor: Actor, key: string, params: Params, tails: GroupTail[]): Promise<Array<ListResult & { childCounts: Record<Id, number> }>> {
  const { board, defs, view, state } = await context(tx, actor, key, params);
  if (view.kind !== "table" || !state.groupBy) throw new DomainError("validation", "That view isn't a grouped table.");
  const out: Array<ListResult & { childCounts: Record<Id, number> }> = [];
  for (const t of tails) {
    const page = await withLinks(tx, actor, defs, view, state, await listOn(tx, actor, sectionQuery(board, defs, state, t.key, t.cursor), t.want));
    out.push({ ...page, childCounts: await childCounts(tx, actor, defs, page.rows.map((r) => r.id)) });
  }
  return out;
}

/**
 * Through the same view query (filter, search, access) as the page, so a row that no longer matches, or
 * can no longer be read, is simply absent.
 */
export async function loadRowsByNumber(tx: Tx, actor: Actor, key: string, params: Params, numbers: number[]): Promise<RecordRow[]> {
  const { board, defs, view, state } = await context(tx, actor, key, params);
  if (view.kind !== "table") throw new DomainError("validation", "That view isn't a table.");
  if (!numbers.length) return [];
  const q = tableQuery(board, state);
  const byNumber: Condition = { op: "in", left: { attr: "number" }, right: numbers };
  return (await withLinks(tx, actor, defs, view, state, await listRecords(tx, actor, { ...q, filter: and(q.filter ?? null, byNumber), limit: MAX_LIMIT }))).rows;
}

/**
 * Through the view's own query, for a live change to a record the table hasn't loaded. An id the reader
 * can't read, or one the filter leaves out, comes back as nothing.
 */
export async function loadRowsById(tx: Tx, actor: Actor, key: string, params: Params, ids: Id[]): Promise<RecordRow[]> {
  if (!ids.length) return [];
  const { board, defs } = await context(tx, actor, key, params);
  const found = (await tx.execute<{ number: string }>(sql`
    SELECT number::text FROM ${ident(defs.tableName)} WHERE board_id = ${board.id} AND id = ANY(${`{${ids.join(",")}}`}::uuid[])`)) as unknown as Array<{ number: string }>;
  return loadRowsByNumber(tx, actor, key, params, found.map((r) => Number(r.number)));
}

export async function loadKanbanColumn(tx: Tx, actor: Actor, key: string, params: Params, stageId: Id | null, cursor: string, want?: number): Promise<ListResult & { covers: Record<Id, Cover> }> {
  const { board, defs, view, state } = await context(tx, actor, key, params);
  const field = statusFieldOf(view, defs);
  const stage = stageId === null ? null : stagesOf(defs, field).find((s) => s.id === stageId);
  if (stage === undefined) throw notFound("column");
  const page = await withLinks(tx, actor, defs, view, state, await listOn(tx, actor, columnQuery(board, state, field.key, stage, cursor), want));
  return { ...page, covers: await coversFor(tx, defs, page.rows, view.definition.kanban?.coverField) };
}

export type { ViewDefinition };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** At most about 6 weeks plus margin. */
export async function loadCalendarRange(tx: Tx, actor: Actor, key: string, params: Params, from: string, to: string): Promise<CalendarData> {
  const { board, defs, view, state } = await context(tx, actor, key, params);
  if (view.kind !== "calendar") throw new DomainError("validation", "That view isn't a calendar.");
  if (!DAY.test(from) || !DAY.test(to) || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to)) || to <= from
    || Date.parse(to) - Date.parse(from) > 62 * 86_400_000) throw new DomainError("validation", "That date range isn't one a calendar shows.");
  return loadCalendar(tx, actor, board, defs, view, state, from, to);
}

/**
 * Up to `want` rows after `cursor`, which is bound to this viewer and this view's query, so it can't be
 * carried onto another board or filter.
 */
export async function loadTimelinePage(tx: Tx, actor: Actor, key: string, params: Params, cursor: string, want: number): Promise<TimelineData> {
  const { board, defs, view, state } = await context(tx, actor, key, params);
  if (view.kind !== "timeline") throw new DomainError("validation", "That view isn't a timeline.");
  if (!Number.isInteger(want) || want < 1 || want > TIMELINE_CAP) throw new DomainError("validation", "That's more of the timeline than one request reads.");
  return loadTimeline(tx, actor, board, defs, view, state, cursor, want);
}
