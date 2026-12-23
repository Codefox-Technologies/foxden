import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { grantOn, loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { assertCanWrite } from "@/lib/access/decision";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid, newId } from "@/lib/ids";
import { readableCard } from "../card/access";
import { DomainError, notFound } from "../errors";
import { lockForWrite, type CommandContext, type Locked } from "../records/commands";
import { invalidateTime } from "../computed/invalidate";
import { appendRecordEvent } from "../records/events";
import { runWriteHooks } from "../records/hooks";
import type { FieldDef, Id, ObjectTypeDef } from "../types";
import { readableDescendantIds, readableRecordRefs, uuidArray } from "./readable";

/**
 * Every duration is an integer number of SECONDS, never a float. Writes need the `update` write action;
 * SOMEONE ELSE's time also needs `edit_all`. Unreadable is `not_found`, and entries on a record the reader
 * can't see are absent from every list and total. A running timer is a database row with no duration yet,
 * so it survives reloads and devices.
 */

export const MAX_ENTRY_S = 7 * 24 * 60 * 60;
export const NOTE_MAX = 2000;

export interface TimeEntryView {
  id: Id; recordId: Id; fieldId: Id; fieldKey: string;
  principalId: Id; principalName: string;
  source: "timer" | "manual";
  startedAt: Date; endedAt: Date | null;
  /** Whole seconds; null while the timer runs. */
  durationS: number | null;
  running: boolean;
  note: string; billable: boolean;
  createdBy: Id; createdAt: Date;
}

const invalid = (message: string, details?: Record<string, unknown>) => new DomainError("validation", message, details);

export const secondsBetween = (start: Date, end: Date): number => Math.floor((end.getTime() - start.getTime()) / 1000);

function entryView(r: Record<string, unknown>, fieldKey: string): TimeEntryView {
  const durationS = r.duration_s === null || r.duration_s === undefined ? null : Number(r.duration_s);
  return {
    id: r.id as Id, recordId: r.record_id as Id, fieldId: r.field_id as Id, fieldKey,
    principalId: r.principal_id as Id, principalName: (r.principal_name as string) ?? "",
    source: r.source as TimeEntryView["source"],
    startedAt: toDate(r.started_at)!, endedAt: toDate(r.ended_at),
    durationS, running: durationS === null,
    note: r.note as string, billable: r.billable as boolean,
    createdBy: r.created_by as Id, createdAt: toDate(r.created_at)!,
  };
}

const ENTRY_SELECT = sql`SELECT e.*, p.name AS principal_name, f.key AS field_key
  FROM time_entry e JOIN principal p ON p.id = e.principal_id JOIN field f ON f.id = e.field_id`;

async function loadEntry(tx: Tx, id: Id): Promise<TimeEntryView | null> {
  const r = await one<Record<string, unknown>>(tx, sql`${ENTRY_SELECT} WHERE e.id = ${id}`);
  return r ? entryView(r, r.field_key as string) : null;
}

/** Asked only after the read check. */
function timeField(defs: ObjectTypeDef, key: unknown): FieldDef {
  const f = typeof key === "string" ? defs.fields.find((x) => x.key === key && x.type === "time_tracking" && !x.archivedAt) : undefined;
  if (!f) throw invalid(`${defs.name} has no time-tracking field "${String(key)}".`, { field: "field" });
  return f;
}

/**
 * `ending`: a timer left running when the record was archived can still be stopped or discarded, or it
 * would run for ever.
 */
async function lockTimeTarget(ctx: CommandContext, recordId: unknown, ending = false): Promise<Locked> {
  if (!isUuid(recordId)) throw notFound();
  const locked = await lockForWrite(ctx, recordId);
  assertCanWrite(locked.scope, "update", locked.view, locked.view);
  if (locked.rec.row.archivedAt && !ending) throw invalid("This record is archived. Restore it first.");
  return locked;
}

/** Hours-logged rollups read this record's entries. */
const timeChanged = (ctx: CommandContext, locked: Locked) =>
  invalidateTime(ctx.tx, locked.rec.row.workspaceId, locked.defs.id, locked.rec.row.id);

/**
 * cause_ref `time_entry:<id>`. Runs the write hooks, so automations and live updates see it. No version
 * bump: the record's own fields didn't change.
 */
async function timeLogged(ctx: CommandContext, locked: Locked, entryId: Id): Promise<void> {
  const row = locked.rec.row;
  const cause = ctx.cause ?? "command";
  const causeRef = `time_entry:${entryId}`;
  const eventId = await appendRecordEvent(ctx.tx, {
    workspaceId: row.workspaceId, recordId: row.id, boardId: row.boardId, kind: "time_logged", actor: ctx.actor,
    cause, causeRef, recordVersion: row.version, fields: [],
  });
  await runWriteHooks(ctx.tx, {
    kind: "time_logged", actor: ctx.actor, record: row, before: row, eventId, touchedFieldIds: [],
    linkDelta: { added: [], removed: [] }, cause, causeRef,
  });
}

/** A manager's correction, on top of `update`. */
function assertMayActFor(locked: Locked, principalId: Id): void {
  if (principalId === locked.scope.actor.principal.id) return;
  if (grantOn(locked.scope, locked.rec.row.boardId).preset !== "edit_all")
    throw new DomainError("forbidden", "Only someone who can edit everything on this board can change another person's time.");
}

async function assertActivePerson(tx: Tx, workspaceId: Id, principalId: unknown): Promise<Id> {
  if (!isUuid(principalId)) throw invalid("Pick a person.", { field: "principalId" });
  const p = await one<{ id: Id }>(tx, sql`
    SELECT id FROM principal WHERE id = ${principalId} AND workspace_id = ${workspaceId}
      AND deactivated_at IS NULL AND kind IN ('member','guest','agent')`);
  if (!p) throw invalid("That person isn't an active member of this workspace.", { field: "principalId" });
  return p.id;
}

function parseInstant(v: unknown, what: string, field: string): Date {
  const d = v instanceof Date ? v : typeof v === "string" && v.trim() ? new Date(v) : null;
  if (!d || Number.isNaN(d.getTime())) throw invalid(`${what} must be a date and time.`, { field });
  return new Date(Math.floor(d.getTime() / 1000) * 1000); // Whole seconds: durations stay exact
}

function parseNote(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") throw invalid("A note must be text.", { field: "note" });
  const s = v.trim();
  if (s.length > NOTE_MAX) throw invalid(`Notes can be up to ${NOTE_MAX} characters.`, { field: "note" });
  return s;
}

/** A start plus an end, a duration (whole seconds), or both when they agree. Between 1 second and 7 days. */
export function resolveSpan(input: { startedAt: unknown; endedAt?: unknown; durationS?: unknown }): { startedAt: Date; endedAt: Date | null; durationS: number } {
  const startedAt = parseInstant(input.startedAt, "The start", "startedAt");
  const hasEnd = input.endedAt !== undefined && input.endedAt !== null && input.endedAt !== "";
  const hasDur = input.durationS !== undefined && input.durationS !== null && input.durationS !== "";
  if (!hasEnd && !hasDur) throw invalid("Give an end time or a duration.", { field: "durationS" });
  let durationS: number;
  let endedAt: Date | null = null;
  if (hasDur) {
    const n = typeof input.durationS === "string" ? Number(input.durationS) : input.durationS;
    if (typeof n !== "number" || !Number.isInteger(n)) throw invalid("A duration is a whole number of seconds.", { field: "durationS" });
    durationS = n;
  }
  if (hasEnd) {
    endedAt = parseInstant(input.endedAt, "The end", "endedAt");
    if (endedAt < startedAt) throw invalid("The end must be after the start.", { field: "endedAt" });
    const span = secondsBetween(startedAt, endedAt);
    if (hasDur && durationS! !== span) throw invalid("The duration doesn't match the start and end.", { field: "durationS" });
    durationS = span;
  }
  if (durationS! < 1) throw invalid("An entry must be at least a second long.", { field: "durationS" });
  if (durationS! > MAX_ENTRY_S) throw invalid("An entry can be at most 7 days long.", { field: "durationS" });
  return { startedAt, endedAt, durationS: durationS! };
}

/** Idempotent: a timer already running there is returned as it is (a second tab, a reload). */
export async function startTimer(ctx: CommandContext, input: { recordId: Id; field: string }): Promise<TimeEntryView> {
  const locked = await lockTimeTarget(ctx, input.recordId);
  const f = timeField(locked.defs, input.field);
  const me = ctx.actor.principal.id;
  const running = await one<{ id: Id }>(ctx.tx, sql`
    SELECT id FROM time_entry WHERE principal_id = ${me} AND record_id = ${locked.rec.row.id} AND field_id = ${f.id}
      AND duration_s IS NULL AND deleted_at IS NULL`);
  if (running) return (await loadEntry(ctx.tx, running.id))!;
  const id = newId();
  const now = new Date(Math.floor((ctx.now ?? new Date()).getTime() / 1000) * 1000);
  await ctx.tx.execute(sql`
    INSERT INTO time_entry (id, workspace_id, record_id, field_id, principal_id, source, started_at, created_by, updated_by, created_at, updated_at)
    VALUES (${id}, ${locked.rec.row.workspaceId}, ${locked.rec.row.id}, ${f.id}, ${me}, 'timer', ${now.toISOString()}::timestamptz,
            ${me}, ${me}, ${now.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz)`);
  // Tells whoever has the record open that a timer runs. No time is logged yet: no hook, and the histories
  // leave it out.
  await appendRecordEvent(ctx.tx, {
    workspaceId: locked.rec.row.workspaceId, recordId: locked.rec.row.id, boardId: locked.rec.row.boardId, kind: "time_logged", actor: ctx.actor,
    cause: ctx.cause ?? "command", causeRef: `timer:${id}`, recordVersion: locked.rec.row.version, fields: [],
  });
  return (await loadEntry(ctx.tx, id))!;
}

/** Whole seconds elapsed, capped at 7 days (the end moves back to match). */
export async function stopTimer(ctx: CommandContext, input: { recordId: Id; field: string; note?: string; billable?: boolean }): Promise<TimeEntryView> {
  const locked = await lockTimeTarget(ctx, input.recordId, true);
  const f = timeField(locked.defs, input.field);
  const me = ctx.actor.principal.id;
  const r = await one<{ id: Id; started_at: unknown }>(ctx.tx, sql`
    SELECT id, started_at FROM time_entry WHERE principal_id = ${me} AND record_id = ${locked.rec.row.id} AND field_id = ${f.id}
      AND duration_s IS NULL AND deleted_at IS NULL FOR UPDATE`);
  if (!r) throw invalid("There's no timer running here.");
  const startedAt = toDate(r.started_at)!;
  const now = ctx.now ?? new Date();
  const durationS = Math.min(Math.max(secondsBetween(startedAt, now), 0), MAX_ENTRY_S);
  const endedAt = new Date(startedAt.getTime() + durationS * 1000);
  const note = input.note === undefined ? null : parseNote(input.note);
  const billable = input.billable === undefined ? null : input.billable === true;
  await ctx.tx.execute(sql`
    UPDATE time_entry SET duration_s = ${durationS}, ended_at = ${endedAt.toISOString()}::timestamptz,
      note = COALESCE(${note}, note), billable = COALESCE(${billable}::boolean, billable),
      updated_by = ${me}, updated_at = ${now.toISOString()}::timestamptz
    WHERE id = ${r.id}`);
  await timeChanged(ctx, locked);
  await timeLogged(ctx, locked, r.id);
  return (await loadEntry(ctx.tx, r.id))!;
}

export interface LogTimeInput {
  recordId: Id; field: string;
  /** Whose time; defaults to the actor. Anyone else needs edit_all on the board. */
  principalId?: Id;
  startedAt: string | Date; endedAt?: string | Date | null; durationS?: number | null;
  note?: string; billable?: boolean;
}

export async function logTime(ctx: CommandContext, input: LogTimeInput): Promise<TimeEntryView> {
  const locked = await lockTimeTarget(ctx, input.recordId);
  const f = timeField(locked.defs, input.field);
  const ws = locked.rec.row.workspaceId;
  const who = input.principalId === undefined ? ctx.actor.principal.id : await assertActivePerson(ctx.tx, ws, input.principalId);
  assertMayActFor(locked, who);
  const span = resolveSpan(input);
  const note = parseNote(input.note);
  const me = ctx.actor.principal.id;
  const now = (ctx.now ?? new Date()).toISOString();
  const id = newId();
  await ctx.tx.execute(sql`
    INSERT INTO time_entry (id, workspace_id, record_id, field_id, principal_id, source, started_at, ended_at, duration_s,
                            note, billable, created_by, updated_by, created_at, updated_at)
    VALUES (${id}, ${ws}, ${locked.rec.row.id}, ${f.id}, ${who}, 'manual', ${span.startedAt.toISOString()}::timestamptz,
            ${span.endedAt ? span.endedAt.toISOString() : null}::timestamptz, ${span.durationS}, ${note}, ${input.billable !== false},
            ${me}, ${me}, ${now}::timestamptz, ${now}::timestamptz)`);
  await timeChanged(ctx, locked);
  await timeLogged(ctx, locked, id);
  return (await loadEntry(ctx.tx, id))!;
}

/** Its record is locked first. Unknown or unreadable is not_found. */
async function lockEntry(ctx: CommandContext, entryId: unknown): Promise<{ locked: Locked; entry: TimeEntryView }> {
  if (!isUuid(entryId)) throw notFound("time entry");
  const head = await one<{ record_id: Id; running: boolean }>(ctx.tx, sql`
    SELECT record_id, duration_s IS NULL AS running FROM time_entry WHERE id = ${entryId} AND workspace_id = ${ctx.actor.principal.workspaceId} AND deleted_at IS NULL`);
  if (!head) throw notFound("time entry");
  let locked: Locked;
  try {
    locked = await lockTimeTarget(ctx, head.record_id, head.running);
  } catch (e) {
    if (e instanceof DomainError && e.code === "not_found") throw notFound("time entry");
    throw e;
  }
  const row = await one<{ record_id: Id; deleted_at: unknown }>(ctx.tx, sql`
    SELECT record_id, deleted_at FROM time_entry WHERE id = ${entryId} FOR UPDATE`);
  if (!row || row.deleted_at || row.record_id !== head.record_id) throw notFound("time entry");
  const entry = (await loadEntry(ctx.tx, entryId))!;
  assertMayActFor(locked, entry.principalId);
  return { locked, entry };
}

/** Soft; a running timer too: that discards it. */
export async function deleteTimeEntry(ctx: CommandContext, input: { entryId: Id }): Promise<void> {
  const { locked, entry } = await lockEntry(ctx, input.entryId);
  await ctx.tx.execute(sql`
    UPDATE time_entry SET deleted_at = ${(ctx.now ?? new Date()).toISOString()}::timestamptz, deleted_by = ${ctx.actor.principal.id}
    WHERE id = ${entry.id}`);
  await timeChanged(ctx, locked);
}

/** Newest first, running timers included. */
export async function listTimeEntries(tx: Tx, actor: Actor, recordId: Id): Promise<TimeEntryView[]> {
  const { rec } = await readableCard(tx, actor, recordId);
  const r = await rows<Record<string, unknown>>(tx, sql`
    ${ENTRY_SELECT} WHERE e.record_id = ${rec.row.id} AND e.deleted_at IS NULL
    ORDER BY e.started_at DESC, e.id DESC`);
  return r.map((x) => entryView(x, x.field_key as string));
}

export interface Totals { totalS: number; billableS: number }
export interface RecordTimeTotals extends Totals {
  /** Per time-tracking field of the record's type (every live one, zero included). */
  byField: Array<{ fieldKey: string; fieldName: string } & Totals>;
  /** Walked through readable sub-records only. */
  withSubRecords: Totals;
  /** Running timers on this record (not in the totals until stopped). */
  running: number;
}

async function sumOver(tx: Tx, recordIds: Id[]): Promise<Array<{ field_id: Id } & Totals>> {
  if (!recordIds.length) return [];
  const r = await rows<{ field_id: Id; total: string; billable: string }>(tx, sql`
    SELECT field_id, COALESCE(sum(duration_s), 0)::text AS total,
           COALESCE(sum(duration_s) FILTER (WHERE billable), 0)::text AS billable
    FROM time_entry WHERE record_id = ANY(${uuidArray(recordIds)}) AND deleted_at IS NULL AND duration_s IS NOT NULL
    GROUP BY field_id`);
  return r.map((x) => ({ field_id: x.field_id, totalS: Number(x.total), billableS: Number(x.billable) }));
}

const add = (rows: Totals[]): Totals => rows.reduce((a, b) => ({ totalS: a.totalS + b.totalS, billableS: a.billableS + b.billableS }), { totalS: 0, billableS: 0 });

/** A sub-record the reader can't see adds nothing, not even its existence through a changed total. */
export async function recordTimeTotals(tx: Tx, actor: Actor, recordId: Id): Promise<RecordTimeTotals> {
  const { scope, defs, rec } = await readableCard(tx, actor, recordId);
  const own = await sumOver(tx, [rec.row.id]);
  const subs = await readableDescendantIds(tx, scope, rec.row.id);
  const below = await sumOver(tx, subs);
  const running = await one<{ n: number }>(tx, sql`
    SELECT count(*)::int AS n FROM time_entry WHERE record_id = ${rec.row.id} AND deleted_at IS NULL AND duration_s IS NULL`);
  const byField = defs.fields.filter((f) => f.type === "time_tracking" && !f.archivedAt).map((f) => ({
    fieldKey: f.key, fieldName: f.name, ...add(own.filter((o) => o.field_id === f.id)),
  }));
  const total = add(own);
  return { ...total, byField, withSubRecords: add([total, add(below)]), running: running?.n ?? 0 };
}

export interface PersonTimeEntry extends TimeEntryView { record: { id: Id; displayId: string; title: string } }

/**
 * Entries that START in [from, to), or running timers, on records THE READER can read; the rest are left
 * out of the list and the totals.
 */
export async function personTimeEntries(
  tx: Tx, actor: Actor, input: { principalId: Id; from: Date; to: Date } | { principalId: Id; running: true }, scope?: AccessScope,
): Promise<{ entries: PersonTimeEntry[] } & Totals> {
  if (!isUuid(input.principalId)) throw notFound("person");
  const s = scope ?? await loadAccessScope(tx, actor);
  const r = await rows<Record<string, unknown>>(tx, sql`
    ${ENTRY_SELECT} WHERE e.workspace_id = ${actor.principal.workspaceId} AND e.principal_id = ${input.principalId}
      AND e.deleted_at IS NULL AND ${"running" in input ? sql`e.duration_s IS NULL`
        : sql`e.started_at >= ${input.from.toISOString()}::timestamptz AND e.started_at < ${input.to.toISOString()}::timestamptz`}
    ORDER BY e.started_at, e.id`);
  const refs = await readableRecordRefs(tx, s, r.map((x) => x.record_id as Id));
  const entries: PersonTimeEntry[] = [];
  for (const x of r) {
    const ref = refs.get(x.record_id as Id);
    if (ref) entries.push({ ...entryView(x, x.field_key as string), record: ref });
  }
  const done = entries.filter((e) => e.durationS !== null);
  return {
    entries,
    totalS: done.reduce((n, e) => n + e.durationS!, 0),
    billableS: done.filter((e) => e.billable).reduce((n, e) => n + e.durationS!, 0),
  };
}
