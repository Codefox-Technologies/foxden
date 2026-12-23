import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, readableBoardByKey, type AccessScope } from "@/lib/access/boards";
import { assertCanWrite, fieldHidden, fieldReadOnly, recordAccessView } from "@/lib/access/decision";
import { one, rows, type Tx } from "@/lib/db/tx";
import { ident } from "../ddl/manager";
import { loadTypeDefs } from "../defs";
import { DomainError, notFound } from "../errors";
import type { Condition } from "../query/ast";
import { listRecords } from "../query/list";
import { changedSince, updateRecord, type CommandContext } from "../records/commands";
import { loadRecords } from "../records/rows";
import type { BoardRow, FieldDef, Id, ObjectTypeDef, RecordRow } from "../types";
import { boardCalendar, workdaysFor } from "./calendar";
import { CascadeRefused, planCascade, type Dep, type DepType, type Task } from "./model";
import { normaliseSchedule, type BoardSchedule } from "./settings";
import { isDay, type Workdays } from "./workdays";

/**
 * A move is planned, then applied: applying plans again under the board's schedule lock and refuses if the
 * plan is no longer the one the person confirmed. One transaction of ordinary updateRecord writes, and ONE
 * undo entry.
 * Only records the person can read on this board take part: one they can't read is never moved, named,
 * counted or allowed to hold another back.
 */
export const CASCADE_LIMIT = 500;
const GRAPH_LIMIT = 3000;

export interface ScheduleFields { start: FieldDef; end: FieldDef | null; dep: FieldDef; pin: FieldDef | null }
/** YYYY-MM-DD; `end` null for a record with a start only. */
export interface Dates { start: string; end: string | null }

export async function boardScheduleOf(tx: Tx, boardId: Id): Promise<BoardSchedule | null> {
  const r = await one<{ schedule: unknown }>(tx, sql`SELECT schedule FROM board WHERE id = ${boardId}`);
  return r?.schedule ? normaliseSchedule(r.schedule) : null;
}

const live = (defs: ObjectTypeDef, key: string | null | undefined) => (key ? defs.fields.find((f) => f.key === key && !f.archivedAt) : undefined);

/** Refused when the board doesn't auto-schedule. */
export function scheduleFields(defs: ObjectTypeDef, s: BoardSchedule | null): ScheduleFields {
  const start = live(defs, s?.start), dep = live(defs, s?.dependency);
  if (!s?.auto || !start || !dep) throw new DomainError("validation", "This board doesn't schedule automatically. Turn auto-scheduling on from its timeline first.", { reason: "schedule_off" });
  const end = s.end ? live(defs, s.end) ?? null : null;
  const pin = s.pin ? live(defs, s.pin) ?? null : null;
  return { start, end, dep, pin: pin?.type === "checkbox" ? pin : null };
}

export function datesOf(row: Pick<RecordRow, "values">, f: Pick<ScheduleFields, "start" | "end">): Dates | null {
  const v = row.values[f.start.key];
  if (f.start.type === "date_range") {
    const r = v as { start?: unknown; end?: unknown } | null;
    return r && typeof r.start === "string" ? { start: r.start, end: typeof r.end === "string" ? r.end : r.start } : null;
  }
  if (typeof v !== "string") return null;
  const e = f.end ? row.values[f.end.key] : null;
  return { start: v, end: typeof e === "string" ? e : null };
}

/** A range whole; a start, and an end only for a record that has one. */
export function valuesFor(f: Pick<ScheduleFields, "start" | "end">, d: Dates, hadEnd: boolean): Record<string, unknown> {
  if (f.start.type === "date_range") return { [f.start.key]: { start: d.start, end: d.end ?? d.start } };
  return { [f.start.key]: d.start, ...(f.end && hadEnd && d.end ? { [f.end.key]: d.end } : {}) };
}

const spanOf = (w: Workdays, d: Dates) => { const s = w.startIndex(d.start); return { s, e: Math.max(s, w.endIndex(d.end ?? d.start)) }; };

interface Loaded {
  board: BoardRow; defs: ObjectTypeDef; f: ScheduleFields; work: Workdays; scope: AccessScope;
  tasks: Map<Id, Task>; dates: Map<Id, Dates>; shown: Map<Id, RecordRow>;
}

async function load(tx: Tx, actor: Actor, boardKey: string, recordId: Id): Promise<Loaded & { deps: Dep[] }> {
  const scope = await loadAccessScope(tx, actor);
  const board = readableBoardByKey(scope, boardKey);
  if (!board || board.archivedAt) throw notFound("board");
  const defs = await loadTypeDefs(tx, board.objectTypeId);
  const schedule = await boardScheduleOf(tx, board.id);
  const f = scheduleFields(defs, schedule);
  if ((schedule?.end && !f.end) || (schedule?.pin && !f.pin) || [f.start, f.end, f.dep, f.pin].some((field) => field && fieldHidden(scope, field.id)))
    throw new DomainError("forbidden", "These scheduling fields are unavailable.");
  const work = workdaysFor(await boardCalendar(tx, board.workspaceId, schedule));

  // What waits for the record, with parents and children on the way; then what each of those waits for,
  // which holds them back but never moves.
  const reach = (await rows<{ id: Id }>(tx, sql`
    WITH RECURSIVE reach(id) AS (
      SELECT ${recordId}::uuid
      UNION
      SELECT n.id FROM reach r CROSS JOIN LATERAL (
        SELECT l.from_record AS id FROM record_link l WHERE l.field_id = ${f.dep.id} AND l.to_record = r.id
        UNION ALL SELECT c.id FROM record_index c WHERE c.parent_id = r.id
        UNION ALL SELECT p.parent_id FROM record_index p WHERE p.id = r.id AND p.parent_id IS NOT NULL
      ) n
    ) SELECT id FROM reach LIMIT ${GRAPH_LIMIT + 1}`)).map((r) => r.id);
  if (reach.length > GRAPH_LIMIT) throw new DomainError("validation", "This schedule is too large to move at once.");
  const before = (await rows<{ id: Id }>(tx, sql`
    SELECT DISTINCT to_record AS id FROM record_link WHERE field_id = ${f.dep.id} AND from_record = ANY(${`{${reach.join(",")}}`}::uuid[])`)).map((r) => r.id);
  const candidates = [...new Set([...reach, ...before])];
  const onBoard = await rows<{ id: Id; number: string; parent_id: Id | null }>(tx, sql`
    SELECT t.id, t.number::text AS number, ri.parent_id FROM ${ident(defs.tableName)} t JOIN record_index ri ON ri.id = t.id
    WHERE t.id = ANY(${`{${candidates.join(",")}}`}::uuid[]) AND t.board_id = ${board.id} AND t.archived_at IS NULL`);

  // As this person reads them: a start date hidden from them is no task.
  const shown = new Map<Id, RecordRow>();
  const numbers = onBoard.map((r) => Number(r.number));
  for (let i = 0; i < numbers.length; i += 200) {
    const filter: Condition = { all: [{ op: "in", left: { attr: "number" }, right: numbers.slice(i, i + 200) }, { op: "is_not_empty", left: { field: f.start.key } }] };
    for (const r of (await listRecords(tx, actor, { boardIds: [board.id], filter, limit: 200 })).rows) shown.set(r.id, r);
  }
  if (!shown.has(recordId)) throw notFound();
  const parentOf = new Map(onBoard.map((r) => [r.id, r.parent_id]));
  const full = new Map((await loadRecords(tx, defs, [...shown.keys()])).map((r) => [r.row.id, r]));
  const datesRO = fieldReadOnly(scope, f.start.id) || (!!f.end && fieldReadOnly(scope, f.end.id));
  const tasks = new Map<Id, Task>(), dates = new Map<Id, Dates>();
  for (const [id, row] of shown) {
    const d = datesOf(row, f);
    const rec = full.get(id);
    if (!d || !rec) continue;
    let movable = !datesRO;
    if (movable) {
      try { const view = recordAccessView(defs, rec.row); assertCanWrite(scope, "update", view, view); } catch { movable = false; }
    }
    const pinned = !!f.pin && rec.row.values[f.pin.key] === true;
    tasks.set(id, { id, ...spanOf(work, d), pinned, movable, parent: parentOf.get(id) ?? null });
    dates.set(id, d);
  }
  const ids = `{${[...tasks.keys()].join(",")}}`;
  const deps = (await rows<{ from_record: Id; to_record: Id; dep_type: DepType; lag_days: number }>(tx, sql`
    SELECT from_record, to_record, dep_type, lag_days FROM record_link
    WHERE field_id = ${f.dep.id} AND from_record = ANY(${ids}::uuid[]) AND to_record = ANY(${ids}::uuid[])`))
    .map((l) => ({ pred: l.to_record, succ: l.from_record, type: l.dep_type, lag: l.lag_days }));
  return { board, defs, f, work, scope, tasks, dates, shown, deps };
}

export interface PlannedMove {
  id: Id; displayId: string; title: string; version: number;
  from: Dates; to: Dates;
  /** Working days; negative: earlier. */
  days: number;
}
export interface ReschedulePlan {
  moves: PlannedMove[];
  skipped: Array<{ id: Id; displayId: string; title: string; reason: "pinned" | "no_access" }>;
  /** Applying checks that the plan is still this one. */
  signature: string;
}

export interface RescheduleInput { board: string; recordId: Id; set: Record<string, unknown>; expectedVersion?: number }

async function plan(tx: Tx, actor: Actor, input: RescheduleInput): Promise<{ loaded: Loaded; plan: ReschedulePlan }> {
  const loaded = await load(tx, actor, input.board, input.recordId);
  const { f, work, tasks, dates, shown } = loaded;
  const keys = Object.keys(input.set);
  if (!keys.includes(f.start.key) || keys.some((k) => k !== f.start.key && k !== f.end?.key))
    throw new DomainError("validation", "A move on an auto-scheduled timeline changes its start and end dates only.");
  const row = shown.get(input.recordId)!;
  const since = input.expectedVersion === undefined || row.version === input.expectedVersion ? new Set<string>() : await changedSince(tx, row, input.expectedVersion);
  if (!since || since.has(f.start.id) || (f.end && since.has(f.end.id)))
    throw new DomainError("version_conflict", "Someone else changed this record. Showing their version.");
  const was = dates.get(input.recordId);
  const to = datesOf({ values: { ...row.values, ...input.set } }, f);
  if (!was || !to || !isDay(to.start) || (to.end !== null && !isDay(to.end)) || to.start > (to.end ?? to.start)) throw new DomainError("validation", "A record's end can't be before its start.");
  const task = tasks.get(input.recordId)!;
  if (task.movable === false) throw new DomainError("forbidden", "You can't change this record's dates.");
  let result;
  try {
    // Pinned or not: it's the person's own move.
    result = planCascade([...tasks.values()].map((t) => (t.id === input.recordId ? { ...t, pinned: false } : t)), loaded.deps, input.recordId, spanOf(work, to), CASCADE_LIMIT);
  } catch (e) {
    if (!(e instanceof CascadeRefused)) throw e;
    if (e.reason === "parent_smaller") throw new DomainError("validation", `${row.displayId} can't be shorter than its sub-items: it has to span their dates.`, { reason: "parent_smaller" });
    if (e.reason === "too_many") throw new DomainError("validation", `That move would shift more than ${CASCADE_LIMIT} records. Move a smaller part of the plan, or turn auto-scheduling off for it.`, { reason: "too_many" });
    throw new DomainError("cycle", "These records wait for each other in a loop, so they can't be scheduled. Remove one of the dependencies first.");
  }
  const moves: PlannedMove[] = result.moves.map((m) => {
    const r = shown.get(m.id)!;
    const from = dates.get(m.id)!;
    const toDates: Dates = m.id === input.recordId ? to : { start: work.dayAt(m.to.s), end: from.end === null && f.start.type !== "date_range" ? null : work.dayAt(m.to.e) };
    return { id: m.id, displayId: r.displayId, title: r.title, version: r.version, from, to: toDates, days: m.to.s - m.from.s };
  });
  // Real calendar dates too: a weekend can collapse to one working-day index, and a pinned child can stay
  // behind when its parent moves.
  const finalDates = new Map(moves.map((m) => [m.id, m.to]));
  for (const t of tasks.values()) {
    if (!t.parent || !(finalDates.has(t.id) || finalDates.has(t.parent))) continue;
    const parent = finalDates.get(t.parent) ?? dates.get(t.parent);
    const child = finalDates.get(t.id) ?? dates.get(t.id)!;
    if (parent && (parent.start > child.start || (parent.end ?? parent.start) < (child.end ?? child.start)))
      throw new DomainError("validation", "A parent must span all its sub-items. Check for fixed dates.", { reason: "parent_smaller" });
  }
  const skipped = result.skipped.map((x) => { const r = shown.get(x.id)!; return { id: x.id, displayId: r.displayId, title: r.title, reason: x.reason }; });
  const signature = createHash("sha256").update(JSON.stringify({ start: f.start.id, end: f.end?.id, moves: moves.map(({ id, from, to }) => ({ id, from, to })), skipped: skipped.map(({ id, reason }) => ({ id, reason })) })).digest("hex").slice(0, 32);
  return { loaded, plan: { moves, skipped, signature } };
}

export async function previewReschedule(tx: Tx, actor: Actor, input: RescheduleInput): Promise<ReschedulePlan> {
  return (await plan(tx, actor, input)).plan;
}

/**
 * In the caller's command transaction. When the plan has changed since the preview's `signature`, nothing
 * is written and the refusal carries the new plan.
 */
export async function applyReschedule(ctx: CommandContext, input: RescheduleInput & { signature: string }): Promise<{ plan: ReschedulePlan; rows: RecordRow[] }> {
  const scope = await loadAccessScope(ctx.tx, ctx.actor);
  const board = readableBoardByKey(scope, input.board);
  if (!board) throw notFound("board");
  // One cascade at a time per board: a second waits, then plans again on what the first wrote.
  await ctx.tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`work_schedule:${board.id}`}, 0))`);
  const { loaded, plan: p } = await plan(ctx.tx, ctx.actor, input);
  if (p.signature !== input.signature)
    throw new DomainError("version_conflict", "The plan changed while you were looking at it. Check it again.", { reason: "plan_changed", plan: p });
  const out: RecordRow[] = [];
  // In id order, the order every cascade locks rows in, so two can never wait on each other.
  for (const m of [...p.moves].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const set = m.id === input.recordId ? input.set : valuesFor(loaded.f, m.to, m.from.end !== null);
    out.push(await updateRecord(ctx, { recordId: m.id, expectedVersion: m.version, set }));
  }
  return { plan: p, rows: out };
}
