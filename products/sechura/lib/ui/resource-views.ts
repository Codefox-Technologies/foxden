import { boardsByType } from "@/lib/core/records/link-targets";
import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { loadCalendar } from "@/lib/core/capacity/commands";
import {
  computeWorkload, dayLoad, detectConflicts, timedHours,
  type AbsenceSpan, type Calendar, type Conflict, type Period, type Placement, type WeekHours, type WorkItem, type WorkloadRow,
} from "@/lib/core/capacity/math";
import { addDays, daysBetween, isDay, zonedMidnight, zonedParts, type Day } from "@/lib/core/capacity/time";
import { capacityFromHours, DISPATCH_DAY, dayWindow, DEFAULT_WEEK_START, startOfWeek, type WeekStart } from "@/lib/core/workspace/clock";
import { readWeekStart, readWorkingWeek } from "@/lib/core/workspace/settings";
import { DomainError } from "@/lib/core/errors";
import type { Condition } from "@/lib/core/query/ast";
import { listableBoardIds, listRecords, listUpTo, todayIn, type ListQuery } from "@/lib/core/query/list";
import type { BoardRow, FieldDef, Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import type { BoardView, DispatchSettings, WorkloadSettings } from "@/lib/core/views/types";
import { one, rows as sqlRows, type Tx } from "@/lib/db/tx";
import { peopleDirectory, type Person } from "./directory";
import type { Params, ViewState } from "./view-state";
import { colourIn } from "./view-data";
import { colourFieldOf } from "@/lib/core/views/types";

/**
 * Every record shown or counted is read through `listRecords`: one the viewer can't read is never drawn,
 * never placed on a row, and never adds to the capacity totals they see. Resource rows are themselves
 * records, listed the same way.
 */
export const MAX_RECORDS = 2000;
export const MAX_RESOURCES = 50;
export const UNSCHEDULED_LIMIT = 50;

export interface RecordRef { id: Id; displayId: string; title: string; version: number }
const refOf = (r: RecordRow): RecordRef => ({ id: r.id, displayId: r.displayId, title: r.title, version: r.version });

const one1 = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const and = (...cs: Array<Condition | null | undefined>): Condition | null => {
  const list = cs.filter((c): c is Condition => !!c);
  return list.length === 0 ? null : list.length === 1 ? list[0]! : { all: list };
};

/** Up to `cap`. */
export async function listAll(tx: Tx, actor: Actor, q: Omit<ListQuery, "limit" | "cursor">, cap = MAX_RECORDS): Promise<{ rows: RecordRow[]; truncated: boolean }> {
  const page = await listUpTo(tx, actor, q, cap);
  return { rows: page.rows, truncated: !!page.nextCursor };
}

async function workspaceTimezone(tx: Tx, actor: Actor): Promise<string> {
  return (await one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${actor.principal.workspaceId}`))?.timezone ?? "Europe/London";
}

function fieldOf(defs: ObjectTypeDef, key: string | undefined, view: BoardView): FieldDef {
  const f = defs.fields.find((x) => x.key === key && !x.archivedAt);
  if (!f) throw new DomainError("validation", `The view "${view.name}" names a field this board no longer has.`);
  return f;
}

/** Falls in or overlaps `from` to `to`. */
export function windowCondition(f: FieldDef, from: Day, to: Day, tz: string): Condition {
  const left = { field: f.key };
  if (f.type === "date") return { all: [{ op: "gte", left, right: from }, { op: "lte", left, right: to }] };
  // It contains the window's first day or starts inside it.
  if (f.type === "date_range") return { any: [{ op: "contains", left, right: from }, { all: [{ op: "gte", left, right: from }, { op: "lte", left, right: to }] }] };
  return { all: [
    { op: "gte", left, right: new Date(zonedMidnight(from, tz)).toISOString() },
    { op: "lt", left, right: new Date(zonedMidnight(addDays(to, 1), tz)).toISOString() },
  ] };
}

/** As local days; null when it has none. */
export function daySpan(f: FieldDef, value: unknown, tz: string): { start: Day; end: Day } | null {
  if (value === null || value === undefined) return null;
  if (f.type === "date") return isDay(value) ? { start: value, end: value } : null;
  if (f.type === "date_range") {
    const v = value as { start?: unknown; end?: unknown };
    return isDay(v.start) && isDay(v.end) ? { start: v.start, end: v.end } : null;
  }
  const ms = Date.parse(String(value));
  if (Number.isNaN(ms)) return null;
  const d = zonedParts(ms, tz).day;
  return { start: d, end: d };
}

/** A number field holds hours; a duration field holds minutes. */
export function hoursOf(f: FieldDef, value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return f.type === "duration" ? value / 60 : value;
}

const assigneesOf = (f: FieldDef, value: unknown): Id[] =>
  f.type === "person" ? (typeof value === "string" ? [value] : []) : Array.isArray(value) ? (value as Id[]) : [];

/** Members and guests, by name. */
async function peopleRows(tx: Tx, actor: Actor): Promise<Person[]> {
  return (await peopleDirectory(tx, actor)).filter((p) => p.kind !== "agent");
}

function calendarJson(cal: Calendar): { capacity: Record<Id, WeekHours>; absences: AbsenceSpan[] } {
  return { capacity: Object.fromEntries(cal.capacity), absences: [...cal.absences] };
}

export interface WorkloadData {
  settings: WorkloadSettings;
  period: Period; from: Day; to: Day; today: Day;
  people: Person[];
  rows: WorkloadRow[];
  records: Record<Id, RecordRef>;
  capacity: Record<Id, WeekHours>;
  /** The workspace's working hours, else 8 h Monday to Friday. */
  defaultCapacity: WeekHours;
  absences: AbsenceSpan[];
  truncated: boolean;
  /** Admins set anyone's capacity and absences; everyone records their own absences. */
  canManage: boolean;
  me: Id;
}

export function workloadWindow(params: Params, today: Day, weekStart: WeekStart = DEFAULT_WEEK_START): { period: Period; from: Day; to: Day } {
  const period: Period = one1(params.period) === "day" ? "day" : "week";
  const raw = one1(params.from);
  const anchor = isDay(raw) ? raw : today;
  const from = startOfWeek(anchor, weekStart);
  return { period, from, to: addDays(from, period === "day" ? 13 : 7 * 8 - 1) };
}

export async function loadWorkload(tx: Tx, actor: Actor, board: BoardRow, defs: ObjectTypeDef, view: BoardView, state: ViewState, params: Params): Promise<WorkloadData> {
  const s = view.definition.workload!;
  const person = fieldOf(defs, s.personField, view);
  const date = fieldOf(defs, s.dateField, view);
  const effort = fieldOf(defs, s.effortField, view);
  const tz = await workspaceTimezone(tx, actor);
  const today = todayIn(tz);
  const weekStart = await readWeekStart(tx, actor.principal.workspaceId);
  const { period, from, to } = workloadWindow(params, today, weekStart);

  const { rows, truncated } = await listAll(tx, actor, {
    boardIds: [board.id], search: state.search || undefined,
    filter: and(state.filter, windowCondition(date, from, to, tz), { op: "is_not_empty", left: { field: person.key } }, { op: "is_not_empty", left: { field: effort.key } }),
  });
  const items: WorkItem[] = [];
  const records: Record<Id, RecordRef> = {};
  for (const r of rows) {
    const span = daySpan(date, r.values[date.key], tz);
    const hours = hoursOf(effort, r.values[effort.key]);
    const assignees = assigneesOf(person, r.values[person.key]);
    if (!span || hours === null || !assignees.length) continue;
    items.push({ recordId: r.id, assignees, start: span.start, end: span.end, hours });
    records[r.id] = refOf(r);
  }
  const people = await peopleRows(tx, actor);
  // Spreading an item needs the calendar over its whole span, not just the window.
  const spanFrom = items.reduce((m, i) => (i.start < m ? i.start : m), from);
  const spanTo = items.reduce((m, i) => (i.end > m ? i.end : m), to);
  const cal = await loadCalendar(tx, actor, people.map((p) => p.id), spanFrom, spanTo);
  const rowsOut = computeWorkload({ people: people.map((p) => p.id), items, from, to, period, calendar: cal, weekStart });
  const shown = calendarJson(cal);
  return {
    settings: s, period, from, to, today, people, rows: rowsOut, records,
    capacity: shown.capacity, defaultCapacity: cal.defaultWeek ?? (capacityFromHours(null) as unknown as WeekHours),
    absences: shown.absences.filter((a) => a.end >= from && a.start <= to),
    truncated, canManage: capabilitiesOf(actor).has("members.manage"), me: actor.principal.id,
  };
}

export type DispatchMode = "hours" | "days";
export interface DispatchRowRef { id: string; name: string; kind: "person" | "resource" | "unassigned" }
export interface DispatchJob extends RecordRef {
  /** "" = unassigned. */
  rowIds: string[];
  /** For timed jobs, local start/end hour (fractional). */
  startDay: Day; endDay: Day;
  startHour: number | null; endHour: number | null;
  hours: number | null;
  conflicts: Conflict[];
  /** Its first status's palette key; null without one. */
  colour?: string | null;
}
export interface DispatchData {
  settings: DispatchSettings;
  mode: DispatchMode;
  timed: boolean;
  anchor: Day; from: Day; to: Day; today: Day; timezone: string;
  days: Day[];
  hours: number[];
  rows: DispatchRowRef[];
  jobs: DispatchJob[];
  unscheduled: RecordRef[];
  /** Row id, then day (people rows only). */
  loads: Record<string, Record<Day, { assigned: number; available: number }>>;
  absences: AbsenceSpan[];
  truncated: boolean;
  rowsTruncated: boolean;
}

export function dispatchWindow(params: Params, today: Day, timed: boolean, weekStart: WeekStart = DEFAULT_WEEK_START): { mode: DispatchMode; anchor: Day; from: Day; to: Day } {
  const raw = one1(params.date);
  const anchor = isDay(raw) ? raw : today;
  const mode: DispatchMode = timed && one1(params.span) !== "week" ? "hours" : "days";
  if (mode === "hours") return { mode, anchor, from: anchor, to: anchor };
  const from = startOfWeek(anchor, weekStart);
  return { mode, anchor, from, to: addDays(from, 6) };
}

const TIMED_DEFAULT_MINUTES = 60;

/** A timed interval, or whole / partial days. */
export function placementTime(start: FieldDef, duration: FieldDef | null, r: RecordRow, tz: string):
  { interval: Placement["interval"]; hoursByDay: Map<Day, number | null>; startDay: Day; endDay: Day; startHour: number | null; endHour: number | null; hours: number | null } | null {
  const hours = duration ? hoursOf(duration, r.values[duration.key]) : null;
  if (start.type === "datetime") {
    const ms = Date.parse(String(r.values[start.key] ?? ""));
    if (Number.isNaN(ms)) return null;
    const end = ms + (hours ?? TIMED_DEFAULT_MINUTES / 60) * 3_600_000;
    const a = zonedParts(ms, tz);
    const b = zonedParts(end, tz);
    // The end instant is exclusive: a job ending at midnight fills the previous day through 24:00.
    const endDay = end > ms ? zonedParts(end - 1, tz).day : b.day;
    return {
      interval: { start: ms, end }, hoursByDay: timedHours(ms, end, tz), startDay: a.day, endDay,
      startHour: a.hour + a.minute / 60, endHour: endDay === b.day ? b.hour + b.minute / 60 : 24, hours: (end - ms) / 3_600_000,
    };
  }
  const span = daySpan(start, r.values[start.key], tz);
  if (!span) return null;
  const days = daysBetween(span.start, span.end);
  const whole = { start: Date.parse(`${span.start}T00:00:00Z`), end: Date.parse(`${addDays(span.end, 1)}T00:00:00Z`) };
  // A duration makes it partial-day work: counted toward capacity, spread over its days, never colliding.
  const byDay = new Map<Day, number | null>(days.map((d) => [d, hours === null ? null : hours / days.length]));
  return { interval: hours === null ? whole : null, hoursByDay: byDay, startDay: span.start, endDay: span.end, startHour: null, endHour: null, hours };
}

export async function loadDispatch(tx: Tx, actor: Actor, board: BoardRow, defs: ObjectTypeDef, view: BoardView, state: ViewState, params: Params): Promise<DispatchData> {
  const s = view.definition.dispatch!;
  const rowField = fieldOf(defs, s.rowField, view);
  const start = fieldOf(defs, s.startField, view);
  const duration = s.durationField ? fieldOf(defs, s.durationField, view) : null;
  const colour = colourFieldOf(defs, view.definition);
  const tz = await workspaceTimezone(tx, actor);
  const today = todayIn(tz);
  const timed = start.type === "datetime";
  const { mode, anchor, from, to } = dispatchWindow(params, today, timed, await readWeekStart(tx, actor.principal.workspaceId));
  const window = timed ? null : windowCondition(start, from, to, tz);
  const base = { boardIds: [board.id], search: state.search || undefined };
  const scheduled = timed ? { ...base, timedWindow: { start: start.key, duration: duration?.key,
    from: new Date(zonedMidnight(from, tz)).toISOString(), until: new Date(zonedMidnight(addDays(to, 1), tz)).toISOString() } } : base;
  const viewFilter = state.filter;

  let rows: DispatchRowRef[];
  let rowsTruncated = false;
  let truncated = false;
  const jobRows = new Map<Id, { row: RecordRow; rowIds: string[] }>();
  const place = (r: RecordRow, rowId: string) => {
    const cur = jobRows.get(r.id) ?? { row: r, rowIds: [] };
    if (!cur.rowIds.includes(rowId)) cur.rowIds.push(rowId);
    jobRows.set(r.id, cur);
  };

  if (rowField.type === "link") {
    const scope = await loadAccessScope(tx, actor);
    const types = rowField.options.targetBoardIds
      ? boardsByType(scope, rowField.options.targetBoardIds).keys() : [rowField.options.targetObjectTypeId!];
    const resources: RecordRow[] = [];
    for (const type of types) {
      const boards = (await listableBoardIds(tx, scope, type)).filter((id) => !rowField.options.targetBoardIds || rowField.options.targetBoardIds.includes(id));
      if (!boards.length) continue;
      const res = await listAll(tx, actor, { boardIds: boards, sort: [{ operand: { attr: "title" }, dir: "asc" }] }, MAX_RESOURCES);
      resources.push(...res.rows);
      rowsTruncated ||= res.truncated || resources.length > MAX_RESOURCES;
    }
    if (rowField.options.targetBoardIds) resources.sort((a, b) => a.title.localeCompare(b.title));
    rows = resources.slice(0, MAX_RESOURCES).map((r) => ({ id: r.id, name: r.title, kind: "resource" as const }));
    if (rows.length) {
      // In one read: a read per resource found the window's jobs 50 times.
      const on = { any: rows.map((r) => ({ op: "contains" as const, left: { field: rowField.key }, right: r.id })) };
      const page = await listAll(tx, actor, { ...scheduled, filter: and(viewFilter, window, on) });
      truncated ||= page.truncated;
      const jobsById = new Map(page.rows.map((r) => [r.id, r]));
      const inverse = rowField.options.inverseOf;
      const [job, resource] = inverse ? [sql`to_record`, sql`from_record`] : [sql`from_record`, sql`to_record`];
      for (const e of await sqlRows<{ job: Id; resource: Id }>(tx, sql`
        SELECT ${job} AS job, ${resource} AS resource FROM record_link WHERE field_id = ${inverse ?? rowField.id}
          AND ${job} = ANY(${`{${[...jobsById.keys()].join(",")}}`}::uuid[]) AND ${resource} = ANY(${`{${rows.map((r) => r.id).join(",")}}`}::uuid[])`))
        place(jobsById.get(e.job)!, e.resource);
    }
    const loose = await listAll(tx, actor, { ...scheduled, filter: and(viewFilter, window, { op: "is_empty", left: { field: rowField.key } }) });
    truncated ||= loose.truncated;
    for (const r of loose.rows) place(r, "");
  } else {
    const people = await peopleRows(tx, actor);
    rows = people.map((p) => ({ id: p.id, name: p.name, kind: "person" as const }));
    const known = new Set(people.map((p) => p.id));
    const page = await listAll(tx, actor, { ...scheduled, filter: and(viewFilter, window) });
    truncated = page.truncated;
    for (const r of page.rows) {
      const ids = assigneesOf(rowField, r.values[rowField.key]).filter((id) => known.has(id));
      if (!ids.length) place(r, "");
      for (const id of ids) place(r, id);
    }
  }
  rows.push({ id: "", name: "Unassigned", kind: "unassigned" });

  const days = daysBetween(from, to);
  const personIds = rows.filter((r) => r.kind === "person").map((r) => r.id);
  const placements: Placement[] = [];
  const jobs: DispatchJob[] = [];
  const timeOf = new Map<Id, NonNullable<ReturnType<typeof placementTime>>>();
  let spanFrom = from, spanTo = to;
  for (const { row } of jobRows.values()) {
    const t = placementTime(start, duration, row, tz);
    if (!t) continue;
    timeOf.set(row.id, t);
    if (t.startDay < spanFrom) spanFrom = t.startDay;
    if (t.endDay > spanTo) spanTo = t.endDay;
  }
  const cal = await loadCalendar(tx, actor, personIds, spanFrom, spanTo);
  for (const { row, rowIds } of jobRows.values()) {
    const t = timeOf.get(row.id);
    if (!t || t.endDay < from || t.startDay > to) continue;
    for (const rowId of rowIds) {
      if (rowId === "") continue; // The unassigned lane never conflicts
      placements.push({ recordId: row.id, rowId, rowKind: rowField.type === "link" ? "resource" : "person", interval: t.interval, hoursByDay: t.hoursByDay });
    }
    jobs.push({ ...refOf(row), rowIds, startDay: t.startDay, endDay: t.endDay, startHour: t.startHour, endHour: t.endHour, hours: t.hours, conflicts: [], colour: colourIn(defs, row, colour) });
  }
  const conflicts = detectConflicts(placements, cal);
  for (const j of jobs) j.conflicts = conflicts.get(j.id) ?? [];

  const loads: DispatchData["loads"] = {};
  for (const id of personIds) loads[id] = Object.fromEntries(days.map((d) => [d, dayLoad(placements, cal, id, d)]));

  const unscheduled = (await listRecords(tx, actor, { ...base, limit: UNSCHEDULED_LIMIT, filter: and(viewFilter, { op: "is_empty", left: { field: start.key } }) })).rows.map(refOf);

  return {
    settings: s, mode, timed, anchor, from, to, today, timezone: tz, days,
    // Widened to the workspace's working day.
    hours: ((d) => Array.from({ length: d.end - d.start }, (_, i) => d.start + i))(dayWindow(await readWorkingWeek(tx, actor.principal.workspaceId), DISPATCH_DAY)),
    rows, jobs, unscheduled, loads, absences: calendarJson(cal).absences.filter((a) => a.end >= from && a.start <= to),
    truncated, rowsTruncated,
  };
}
