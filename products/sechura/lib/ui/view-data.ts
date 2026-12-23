import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { DomainError } from "@/lib/core/errors";
import type { Condition } from "@/lib/core/query/ast";
import { groupAggregates, groupCounts, listRecords, listUpTo, type ListQuery } from "@/lib/core/query/list";
import type { BoardRow, FieldDef, Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { boardCalendar } from "@/lib/core/schedule/calendar";
import type { DepType } from "@/lib/core/schedule/model";
import { boardScheduleOf } from "@/lib/core/schedule/plan";
import { schedulesTimeline, type BoardSchedule } from "@/lib/core/schedule/settings";
import { colourFieldOf, SAME_DAY_MILESTONE, timelineGroupOf, type BoardView, type CalendarMode, type ChartMeasure, type ChartType, type FormSettings, type TimelineZoomSetting } from "@/lib/core/views/types";
import { ident } from "@/lib/core/ddl/manager";
import { TIMELINE_FIRST } from "./dated-model";
import type { FormField, FormRaw } from "@/lib/core/views/form-logic";
import { mustAsk } from "@/lib/core/views/form-rules";
import { rows, type Tx } from "@/lib/db/tx";
import type { ViewState } from "./view-state";
import { peopleDirectory, teamDirectory } from "./directory";

/**
 * Records come ONLY from listRecords / groupCounts / groupAggregates. The timeline's dependency edges are
 * restricted to edges whose BOTH ends listRecords just returned, so an arrow never names a record the
 * viewer can't read, or one outside the view.
 */
export const EVENT_CAP = 1000;
export { TIMELINE_CAP, TIMELINE_FIRST, TIMELINE_PAGE } from "./dated-model";
const PAGE = 200;

export interface DatedItem {
  id: Id; displayId: string; title: string; version: number;
  /** YYYY-MM-DD for a date or date range, ISO for a datetime. */
  start: string;
  /** Inclusive end, same form as start; null = a point in time. */
  end: string | null;
  allDay: boolean;
  colour: string | null;
  /** Of the view's "Colour by", by default the main status. */
  stage?: { key: string; label: string; order: number } | null;
  /** Absent when the timeline isn't grouped. */
  group?: { key: string; label: string; order: number; colour: string | null } | null;
  /** The board's fixed-dates tick box is ticked; absent: not. */
  pinned?: true;
  /** Absent: it draws as a bar. */
  milestone?: true;
}
/**
 * `auto`: this is the timeline the board auto-schedules. The working days are those its lags count, with
 * the holidays in the span it shows.
 */
export interface TimelineSchedule {
  auto: boolean;
  settings: BoardSchedule | null;
  calendars: Array<{ key: string; name: string }>;
  calendar: { key: string; name: string } | null;
}
export interface CalendarData {
  startField: FieldDef; endField: FieldDef | null; from: string; to: string; items: DatedItem[]; truncated: boolean;
  /** What it opens on. */
  mode?: CalendarMode;
  /** null: none. */
  colourField?: FieldDef | null;
}
export interface TimelineData {
  startField: FieldDef; endField: FieldDef | null; dependencyField: FieldDef | null;
  /** null: not grouped. The zoom it opens on; absent: from the span. */
  groupField?: FieldDef | null;
  zoom?: TimelineZoomSetting;
  items: DatedItem[];
  /**
   * `from` depends on `to`: the arrow runs from `to`'s bar to `from`'s. On a later page one end may be a
   * record this view's query returned earlier to this viewer, never one they can't read or one outside the
   * view.
   */
  links: Array<{ from: Id; to: Id; type?: DepType; lag?: number }>;
  schedule?: TimelineSchedule;
  /** Absent: none. */
  milestone?: string;
  /** Null when this is the last. */
  nextCursor: string | null;
  /**
   * The earliest start and latest start (with its end) of any record in the view, so the time axis covers
   * the whole view from the first page on. Null when the first page holds every record.
   */
  extent: { start: string; end: string } | null;
}
export interface ChartData { type: ChartType; measure: ChartMeasure; measureField: FieldDef | null; groups: Array<{ key: unknown; count: number; value: number }> }
/** `stages`: the live stages of each status field it asks (key to label), in order. */
export interface FormData {
  settings: FormSettings; fields: FormField[]; stages: Record<string, Array<{ key: string; label: string }>>;
  /** Whatever their condition. */
  mustAsk?: string[];
  /** Only when the form allows it. */
  prefill?: { title?: string; raw: Record<string, FormRaw> };
  /** Null when open. */
  closed?: string | null;
  /** Only while that site is on the workspace's list. */
  redirectTo?: string | null;
}

const and = (...cs: Array<Condition | null | undefined>): Condition | null => {
  const xs = cs.filter((c): c is Condition => !!c);
  return xs.length === 0 ? null : xs.length === 1 ? xs[0]! : { all: xs };
};

function fieldOf(defs: ObjectTypeDef, key: string | null | undefined, what: string): FieldDef {
  const f = defs.fields.find((x) => x.key === key && !x.archivedAt);
  if (!f) throw new DomainError("validation", `This view's ${what} field no longer exists.`);
  return f;
}
const optionalField = (defs: ObjectTypeDef, key: string | null | undefined, what: string) => (key ? fieldOf(defs, key, what) : null);

type Tone = { colour: string | null; key: string; label: string; order: number };
/** From the reader's directory, by id. */
export type GroupNames = ReadonlyMap<string, string>;

/** A stage or choice wears its palette key; a person, team or tick box has none of its own. */
export function toneOf(defs: ObjectTypeDef, row: RecordRow, field: FieldDef | null, names?: GroupNames): Tone | null {
  if (!field) return null;
  const v = row.values[field.key];
  if (field.type === "status") {
    const stages = defs.stages.get(field.id) ?? [];
    const i = stages.findIndex((s) => s.key === v);
    return i < 0 ? null : { colour: stages[i]!.colour, key: stages[i]!.key, label: stages[i]!.label, order: i };
  }
  if (field.type === "select") {
    const choices = field.options.choices ?? [];
    const i = choices.findIndex((c) => c.id === v);
    return i < 0 ? null : { colour: choices[i]!.colour ?? null, key: choices[i]!.id, label: choices[i]!.label, order: i };
  }
  if (field.type === "checkbox") return { colour: null, key: v === true ? "yes" : "no", label: v === true ? field.name : `Not ${field.name.toLowerCase()}`, order: v === true ? 0 : 1 };
  if ((field.type === "person" || field.type === "team") && typeof v === "string") return { colour: null, key: v, label: names?.get(v) ?? "Someone", order: 0 };
  return null;
}

export const colourIn = (defs: ObjectTypeDef, row: RecordRow, field: FieldDef | null): string | null => toneOf(defs, row, field)?.colour ?? null;

const stageParts = (st: Tone | null) =>
  ({ colour: st?.colour ?? null, stage: st ? { key: st.key, label: st.label, order: st.order } : null });

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * Null when it has no start. `colourField` is the view's "Colour by"; `group` the timeline field it sits
 * under.
 */
export function datedItem(defs: ObjectTypeDef, row: RecordRow, start: FieldDef, end: FieldDef | null,
  colourField: FieldDef | null = colourFieldOf(defs, {}), group?: { field: FieldDef | null; names?: GroupNames }): DatedItem | null {
  const v = row.values[start.key];
  if (v === null || v === undefined) return null;
  let s: string, e: string | null = null;
  if (start.type === "date_range") {
    const r = v as { start: string; end: string };
    s = r.start; e = r.end;
  } else {
    s = String(v);
    const ev = end ? row.values[end.key] : null;
    if (typeof ev === "string" && ev >= s) e = ev;
  }
  const tone = toneOf(defs, row, colourField);
  const base: DatedItem = { id: row.id, displayId: row.displayId, title: row.title, version: row.version, start: s, end: e, allDay: start.type !== "datetime", ...stageParts(tone) };
  if (!group?.field) return base;
  const g = toneOf(defs, row, group.field, group.names);
  // Else the bars' colour.
  return { ...base, group: g ? { key: g.key, label: g.label, order: g.order, colour: g.colour ?? (group.field.key === colourField?.key ? tone?.colour ?? null : null) } : null };
}

/** Up to `cap`. */
async function listAll(tx: Tx, actor: Actor, q: ListQuery, cap: number): Promise<{ rows: RecordRow[]; truncated: boolean }> {
  const page = await listUpTo(tx, actor, q, cap);
  return { rows: page.rows, truncated: page.nextCursor !== null };
}

/** `from`/`to` are YYYY-MM-DD, `to` exclusive. */
export async function loadCalendar(tx: Tx, actor: Actor, board: BoardRow, defs: ObjectTypeDef, view: BoardView, state: ViewState, from: string, to: string): Promise<CalendarData> {
  const startField = fieldOf(defs, view.definition.calendar?.startField, "date");
  const endField = optionalField(defs, view.definition.calendar?.endField, "end date");
  // A datetime compares against the window's instants; a date by its day.
  const lo = startField.type === "datetime" ? `${from}T00:00:00Z` : from;
  const hi = startField.type === "datetime" ? `${to}T00:00:00Z` : to;
  const s = { field: startField.key };
  let window: Condition;
  if (startField.type === "date_range") {
    // A range contains the first day or starts inside the window. Both apply before the event cap.
    window = { any: [{ op: "contains", left: s, right: lo },
      { all: [{ op: "gte", left: s, right: lo }, { op: "lt", left: s, right: hi }] }] };
  } else if (endField) {
    const e = { field: endField.key };
    window = { all: [{ op: "lt", left: s, right: hi }, { any: [{ op: "gte", left: e, right: lo },
      { all: [{ op: "is_empty", left: e }, { op: "gte", left: s, right: lo }] }] }] };
  } else {
    window = { all: [{ op: "gte", left: s, right: lo }, { op: "lt", left: s, right: hi }] };
  }
  const q: ListQuery = { boardIds: [board.id], filter: and(state.filter, window), search: state.search || undefined, sort: [{ operand: s, dir: "asc" }] };
  const { rows: found, truncated } = await listAll(tx, actor, q, EVENT_CAP);
  const meets = (x: DatedItem) => (x.allDay ? (x.end ?? x.start) >= from : Date.parse(x.end ?? x.start) >= Date.parse(lo));
  const colour = colourFieldOf(defs, view.definition);
  const items = found.map((r) => datedItem(defs, r, startField, endField, colour)).filter((x): x is DatedItem => !!x && meets(x));
  return { startField, endField, from, to, items, truncated, mode: view.definition.calendar?.mode ?? "month", colourField: colour };
}

/**
 * In the order the chart lists them, so each page only ever adds rows below the last: by stage when the
 * type has a status field ("no stage" last), then by start, then the view's own sort.
 */
export function timelineQuery(board: BoardRow, defs: ObjectTypeDef, view: BoardView, state: ViewState): { q: ListQuery; startField: FieldDef; endField: FieldDef | null; dependencyField: FieldDef | null; groupField: FieldDef | null } {
  const cfg = view.definition.timeline;
  const startField = fieldOf(defs, cfg?.startField, "start");
  const endField = optionalField(defs, cfg?.endField, "end");
  const dependencyField = optionalField(defs, cfg?.dependencyField, "dependency");
  const s = { field: startField.key };
  // By default the main status; first in the order.
  const groupField = timelineGroupOf(defs, view.definition);
  const q: ListQuery = {
    boardIds: [board.id], filter: and(state.filter, { op: "is_not_empty", left: s }), search: state.search || undefined,
    sort: [...(groupField ? [{ operand: { field: groupField.key }, dir: "asc" as const }] : []), { operand: s, dir: "asc" }, ...state.sort],
  };
  return { q, startField, endField, dependencyField, groupField };
}

async function groupNames(tx: Tx, actor: Actor, field: FieldDef | null): Promise<GroupNames | undefined> {
  if (field?.type !== "person" && field?.type !== "team") return undefined;
  const r = field.type === "person"
    ? await peopleDirectory(tx, actor) : await teamDirectory(tx, actor);
  return new Map(r.map((x) => [x.id, x.name]));
}

/**
 * The first (`cursor` null, TIMELINE_FIRST rows) or up to `want` rows from `cursor`. Every row comes from
 * listRecords.
 */
export async function loadTimeline(tx: Tx, actor: Actor, board: BoardRow, defs: ObjectTypeDef, view: BoardView, state: ViewState,
  cursor: string | null = null, want = TIMELINE_FIRST): Promise<TimelineData> {
  const { q, startField, endField, dependencyField, groupField } = timelineQuery(board, defs, view, state);
  const colour = colourFieldOf(defs, view.definition);
  const group = groupField ? { field: groupField, names: await groupNames(tx, actor, groupField) } : undefined;
  const { rows: found, nextCursor: next } = await listUpTo(tx, actor, { ...q, cursor }, want);
  const rawSettings = dependencyField ? await boardScheduleOf(tx, board.id) : null;
  const settings = rawSettings && [rawSettings.start, rawSettings.end, rawSettings.dependency, rawSettings.pin].every(
    (key) => !key || defs.fields.some((f) => f.key === key && !f.archivedAt),
  ) ? rawSettings : null;
  const pin = settings?.pin ? defs.fields.find((f) => f.key === settings.pin && f.type === "checkbox" && !f.archivedAt) : undefined;
  const milestone = view.definition.timeline?.milestone;
  const flags = (r: RecordRow, i: DatedItem): DatedItem => ({
    ...i,
    ...(pin && r.values[pin.key] === true ? { pinned: true as const } : {}),
    ...((!milestone || milestone === SAME_DAY_MILESTONE ? i.end === i.start : !!milestone && r.values[milestone] === true) ? { milestone: true as const } : {}),
  });
  const items = found.flatMap((r) => { const i = datedItem(defs, r, startField, endField, colour, group); return i ? [flags(r, i)] : []; });
  const links = dependencyField && items.length ? await timelineLinks(tx, actor, defs, q, dependencyField, items, cursor !== null) : [];
  // Only when there is more than this page; a later page never needs it again.
  const extent = !cursor && next ? await timelineExtent(tx, actor, defs, q, startField, endField) : null;
  const zoom = view.definition.timeline?.zoom;
  const schedule = !cursor && dependencyField ? await timelineSchedule(tx, board, settings, { startField, endField, dependencyField }) : undefined;
  return {
    startField, endField, dependencyField, groupField, ...(zoom ? { zoom } : {}), ...(milestone ? { milestone } : {}), items, links, nextCursor: next, extent,
    ...(schedule ? { schedule } : {}),
  };
}

async function timelineSchedule(tx: Tx, board: BoardRow, settings: BoardSchedule | null, fields: { startField: FieldDef; endField: FieldDef | null; dependencyField: FieldDef }): Promise<TimelineSchedule> {
  const cal = await boardCalendar(tx, board.workspaceId, settings);
  const calendars = await rows<{ key: string; name: string }>(tx, sql`SELECT key, name FROM business_calendar WHERE workspace_id = ${board.workspaceId} AND archived_at IS NULL ORDER BY name`);
  return {
    auto: schedulesTimeline(settings, { startField: fields.startField.key, endField: fields.endField?.key ?? null, dependencyField: fields.dependencyField.key }),
    settings, calendars, calendar: cal.calendar,
  };
}

/**
 * The first page: both ends on it. A later page: one end on it and the other a record the SAME view query
 * returns to this viewer, so an arrow never names a record they can't read or one outside the view.
 */
async function timelineLinks(tx: Tx, actor: Actor, defs: ObjectTypeDef, q: ListQuery, dep: FieldDef, items: DatedItem[], later: boolean): Promise<TimelineData["links"]> {
  const ids = sql`ARRAY[${sql.join(items.map((i) => sql`${i.id}`), sql`, `)}]::uuid[]`;
  if (!later) {
    if (items.length < 2) return [];
    // Both ends must be rows listRecords returned to THIS actor: nothing else is ever named.
    return (await rows<Edge>(tx, sql`
      SELECT from_record, to_record, dep_type, lag_days FROM record_link
      WHERE field_id = ${dep.id} AND from_record = ANY(${ids}) AND to_record = ANY(${ids})
      ORDER BY from_record, position, id`)).map(linkOf);
  }
  const edges = await rows<Edge>(tx, sql`
    SELECT from_record, to_record, dep_type, lag_days FROM record_link
    WHERE field_id = ${dep.id} AND (from_record = ANY(${ids}) OR to_record = ANY(${ids}))
    ORDER BY from_record, position, id`);
  const onPage = new Set(items.map((i) => i.id));
  const others = [...new Set(edges.flatMap((e) => [e.from_record, e.to_record]).filter((id) => !onPage.has(id)))];
  const inView = new Set<Id>();
  if (others.length) {
    // A link to another type is never in this view; then the view's own query decides.
    const numbers = (await rows<{ number: string }>(tx, sql`
      SELECT number::text AS number FROM ${ident(defs.tableName)}
      WHERE id = ANY(ARRAY[${sql.join(others.map((id) => sql`${id}`), sql`, `)}]::uuid[])`)).map((r) => Number(r.number));
    for (let i = 0; i < numbers.length; i += PAGE) {
      const byNumber: Condition = { op: "in", left: { attr: "number" }, right: numbers.slice(i, i + PAGE) };
      for (const r of (await listRecords(tx, actor, { ...q, filter: and(q.filter, byNumber), limit: PAGE, cursor: null })).rows) inView.add(r.id);
    }
  }
  const known = (id: Id) => onPage.has(id) || inView.has(id);
  return edges.filter((e) => known(e.from_record) && known(e.to_record)).map(linkOf);
}
type Edge = { from_record: Id; to_record: Id; dep_type: DepType; lag_days: number };
/** Only when they aren't finish to start with no lag. */
const linkOf = (l: Edge): TimelineData["links"][number] =>
  ({ from: l.from_record, to: l.to_record, ...(l.dep_type !== "fs" ? { type: l.dep_type } : {}), ...(l.lag_days ? { lag: l.lag_days } : {}) });

/** With its end, else its start. */
async function timelineExtent(tx: Tx, actor: Actor, defs: ObjectTypeDef, q: ListQuery, startField: FieldDef, endField: FieldDef | null): Promise<{ start: string; end: string } | null> {
  const s = { field: startField.key };
  const edge = async (dir: "asc" | "desc") =>
    (await listRecords(tx, actor, { ...q, sort: [{ operand: s, dir }], limit: 1, cursor: null })).rows[0];
  const first = await edge("asc"), last = await edge("desc");
  if (!first || !last) return null;
  const a = datedItem(defs, first, startField, endField), b = datedItem(defs, last, startField, endField);
  let end = b ? b.end ?? b.start : null;
  if (endField) {
    // A separate end field: the latest end may belong to an earlier start.
    const e = (await listRecords(tx, actor, { ...q, filter: and(q.filter, { op: "is_not_empty", left: { field: endField.key } }), sort: [{ operand: { field: endField.key }, dir: "desc" }], limit: 1, cursor: null })).rows[0];
    const ev = e?.values[endField.key];
    if (typeof ev === "string" && (!end || ev > end)) end = ev;
  }
  return a && end ? { start: a.start, end } : null;
}

export async function loadChart(tx: Tx, actor: Actor, board: BoardRow, defs: ObjectTypeDef, view: BoardView, state: ViewState): Promise<ChartData> {
  const chart = view.definition.chart;
  if (!chart) throw new DomainError("validation", `The view "${view.name}" has no chart settings.`);
  const groupBy = state.groupBy ?? view.definition.groupBy;
  if (!groupBy) throw new DomainError("validation", "A chart needs something to group by.");
  const q: ListQuery = { boardIds: [board.id], filter: state.filter, search: state.search || undefined };
  if (chart.measure.agg === "count") {
    const groups = (await groupCounts(tx, actor, q, groupBy)).map((g) => ({ ...g, value: g.count }));
    return { type: chart.type, measure: chart.measure, measureField: null, groups };
  }
  const measureField = fieldOf(defs, chart.measure.field, "measured");
  const groups = (await groupAggregates(tx, actor, q, groupBy, chart.measure)).map((g) => ({ key: g.key, count: g.count, value: g.value ?? 0 }));
  return { type: chart.type, measure: chart.measure, measureField, groups };
}

export function formData(defs: ObjectTypeDef, view: BoardView): FormData {
  const settings = view.definition.form;
  if (!settings) throw new DomainError("validation", `The view "${view.name}" has no form settings.`);
  const fields = settings.fields.map((k) => defs.fields.find((f) => f.key === k && !f.archivedAt)).filter((f): f is FieldDef => !!f);
  const stages: FormData["stages"] = {};
  for (const f of fields) if (f.type === "status")
    stages[f.key] = (defs.stages.get(f.id) ?? []).filter((s) => !s.archivedAt).map((s) => ({ key: s.key, label: s.label }));
  return { settings, fields, stages, mustAsk: fields.filter(mustAsk).map((f) => f.key) };
}

/** Widened to whole weeks either side. */
export function monthWindow(day: string): { from: string; to: string } {
  const first = `${day.slice(0, 7)}-01`;
  const next = new Date(`${first}T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  return { from: addDays(first, -7), to: addDays(next.toISOString().slice(0, 10), 7) };
}
