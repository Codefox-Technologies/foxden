import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import { one, rows, type Tx } from "@/lib/db/tx";
import { loadTypeDefs, typeOfRecord } from "../defs";
import { bookingClash } from "../time/bookings";
import { DomainError, notFound } from "../errors";
import { fieldType } from "../fields/registry";
import {
  archiveRecord, linkRecords, lockForWrite, moveRecordBoard, moveRecordStage, restoreRecord, restoreRecordRank, showRecordToClient, unlinkRecords, updateRecord, type CommandContext,
} from "../records/commands";
import { registerWriteHook, type RecordChange } from "../records/hooks";
import { toApi } from "../records/rows";
import type { FieldDef, Id, RecordRow } from "../types";
import type { DepType } from "../schedule/model";

/**
 * A per-person stack of their UI edits; every event of one transaction is one entry. An undo never
 * rewrites history: it runs COMPENSATING commands through the normal write path.
 * A field is reverted only where it still holds what the entry wrote. Otherwise nothing is written and a
 * per-field conflict list is returned; the caller asks the person, then calls again with `keep` or
 * `overwrite` per field. A link that would replace someone else's edge is a conflict too. A record, or a
 * link's other end, the person can no longer read is `not_found` and nothing changes.
 */

export type UndoDirection = "undo" | "redo";
export type ConflictChoice = "keep" | "overwrite";

export interface UndoConflict {
  /**
   * `<record id>:<field id
   * attr>`: the key of the caller's choice.
   */
  key: string;
  recordId: Id;
  displayId: string;
  /** The field's name (or "Title", "Archived"). */
  field: string;
  /** The field's key, or "title" / "archived_at". */
  fieldKey: string;
  /** API form. Omitted for link fields. */
  current?: unknown;
  /** What the undo (redo) would set, API form. Omitted for link fields. */
  wanted?: unknown;
}

export interface UndoLabel {
  /**
   * "edit", "stage move", "move" (a place in the board's order), "archive", "restore", "link", "unlink",
   * "board move".
   */
  action: string;
  /** The one record's display id, or "3 records". */
  target: string;
}

export type UndoOutcome =
  | { status: "empty"; direction: UndoDirection }
  | { status: "done"; direction: UndoDirection; entryId: number; label: UndoLabel; recordIds: Id[]; bookingClash?: string }
  | { status: "conflict"; direction: UndoDirection; entryId: number; label: UndoLabel; conflicts: UndoConflict[] };

// A create undoes by archiving the record, and redoes by restoring it.
export const BATCH_UNDONE = "Stopped part-way: you undid this batch, so the rest of it wasn't changed.";

const UNDOABLE = new Set(["created", "updated", "stage_changed", "archived", "restored", "linked", "unlinked", "reordered", "moved_board"]);
/** How far back a change can be undone from a board's activity panel. */
export const PANEL_UNDO_DAYS = 7;
const STACK_DEPTH = 100;

/** Absent: finish to start, no lag. */
interface Edge { fieldId: Id; from: Id; to: Id; type?: DepType; lag?: number }

/** `rk`: a board move's place in the order before and after. The move's history row holds only its board. */
interface EntryEvent { e: number; r: Id; k: string; d?: { added: Edge[]; removed: Edge[] }; rk?: [string | null, string | null] }

/**
 * The hook neither records a compensation as a new entry nor misses an edge it removed. On globalThis: the
 * hook and the undo live in different bundles.
 */
const g = globalThis as unknown as { __sechuraUndoReplay?: WeakMap<Tx, Edge[]>; __sechuraUndoRecorded?: WeakSet<Tx>; __sechuraUndoHook?: () => void };
const replaying: WeakMap<Tx, Edge[]> = (g.__sechuraUndoReplay ??= new WeakMap());
/**
 * A compensation that is ALSO a new entry (an undo from the activity panel), so the next Ctrl/Cmd+Z puts
 * it back.
 */
const recordedReplays: WeakSet<Tx> = (g.__sechuraUndoRecorded ??= new WeakSet());

export async function recordUndoEntry(tx: Tx, change: RecordChange): Promise<void> {
  const replay = replaying.get(tx);
  if (replay) {
    replay.push(...change.linkDelta.removed);
    if (!recordedReplays.has(tx)) return;
  }
  if (change.actor.channel !== "ui" || !UNDOABLE.has(change.kind)) return;
  if ((change.cause ?? "command") !== "command") return;
  const d = change.linkDelta;
  const item: EntryEvent = {
    e: change.eventId, r: change.record.id, k: change.kind, ...(d.added.length || d.removed.length ? { d } : {}),
    ...(change.kind === "moved_board" ? { rk: [change.before?.rank ?? null, change.record.rank ?? null] as [string | null, string | null] } : {}),
  };
  const me = change.actor.principal.id;
  const up = await one<{ inserted: boolean }>(tx, sql`
    INSERT INTO undo_entry (workspace_id, principal_id, txid, events)
    VALUES (${change.actor.principal.workspaceId}, ${me}, pg_current_xact_id(), ${JSON.stringify([item])}::jsonb)
    ON CONFLICT (principal_id, txid) DO UPDATE SET events = undo_entry.events || EXCLUDED.events
    RETURNING (xmax = 0) AS inserted`);
  if (!up?.inserted) return;
  // The latest stack, plus every change still undoable from the seven-day panel.
  await tx.execute(sql`
    DELETE FROM undo_entry WHERE principal_id = ${me} AND (state = 'undone' OR (
      created_at <= now() - make_interval(days => ${PANEL_UNDO_DAYS}) AND id <= (
      SELECT id FROM undo_entry WHERE principal_id = ${me} AND state = 'done' ORDER BY id DESC OFFSET ${STACK_DEPTH} LIMIT 1)))`);
}

export function registerUndoHook(): void {
  g.__sechuraUndoHook ??= registerWriteHook(recordUndoEntry);
}

class ConflictSignal extends Error {
  constructor(readonly conflicts: UndoConflict[]) { super("undo_conflict"); }
}

interface ValueChange { boardId: Id; fieldId: Id | null; attr: string | null; first: unknown; last: unknown }
interface EdgeChange extends Edge { initially: boolean; finally: boolean; initiator: Id }
interface Plan { values: Map<string, ValueChange>; edges: EdgeChange[] }

const edgeKey = (e: Edge) => `${e.fieldId}:${e.from}:${e.to}:${e.type ?? "fs"}:${e.lag ?? 0}`;

async function lockTop(tx: Tx, me: Id, direction: UndoDirection) {
  return one<{ id: string; events: EntryEvent[] }>(tx, direction === "undo"
    // ORDER BY the bigint id, not the text output column of the same name: "9" sorts after "12" as text.
    ? sql`SELECT id::text, events FROM undo_entry WHERE principal_id = ${me} AND state = 'done' ORDER BY undo_entry.id DESC LIMIT 1 FOR UPDATE`
    : sql`SELECT id::text, events FROM undo_entry WHERE principal_id = ${me} AND state = 'undone' ORDER BY undo_entry.id ASC LIMIT 1 FOR UPDATE`);
}

/** Records deleted for good leave nothing to put back; the rest still can be. */
async function without(tx: Tx, events: EntryEvent[]): Promise<EntryEvent[]> {
  const ids = [...new Set(events.flatMap((e) => [e.r, ...[...(e.d?.added ?? []), ...(e.d?.removed ?? [])].flatMap((x) => [x.from, x.to])]))];
  const gone = new Set((await rows<{ record_id: Id }>(tx, sql`
    SELECT record_id FROM record_tombstone WHERE record_id = ANY(${`{${ids.join(",")}}`}::uuid[])`)).map((r) => r.record_id));
  if (!gone.size) return events;
  const left = (list: Edge[]) => list.filter((x) => !gone.has(x.from) && !gone.has(x.to));
  return events.filter((e) => !gone.has(e.r)).map((e) => (e.d ? { ...e, d: { added: left(e.d.added), removed: left(e.d.removed) } } : e));
}

/** Each value's first `before` and last `after` across the entry, and each edge's net change. */
async function planOf(tx: Tx, me: Id, events: EntryEvent[]): Promise<Map<Id, Plan>> {
  const ids = events.map((e) => e.e);
  const hist = await rows<{ event_id: string; record_id: Id; board_id: Id; field_id: Id | null; attr: string | null; before: unknown; after: unknown }>(tx, sql`
    SELECT e.id::text AS event_id, e.record_id, e.board_id, f.field_id, f.attr, f.before, f.after
    FROM record_event e JOIN record_event_field f ON f.event_id = e.id
    WHERE e.id = ANY(${`{${ids.join(",")}}`}::bigint[]) AND e.principal_id = ${me}
    ORDER BY e.id, f.id`);
  // In its event's turn.
  for (const ev of events) {
    if (!ev.rk) continue;
    const move = hist.find((h) => Number(h.event_id) === ev.e && h.attr === "board_id");
    if (move) hist.push({ ...move, attr: "rank", before: ev.rk[0], after: ev.rk[1] });
  }
  hist.sort((a, b) => Number(a.event_id) - Number(b.event_id));
  const plans = new Map<Id, Plan>();
  const planFor = (r: Id) => plans.get(r) ?? plans.set(r, { values: new Map(), edges: [] }).get(r)!;
  for (const h of hist) {
    const p = planFor(h.record_id);
    const k = h.field_id ?? h.attr!;
    const v = p.values.get(k);
    if (v) v.last = h.after;
    else p.values.set(k, { boardId: h.board_id, fieldId: h.field_id, attr: h.attr, first: h.before, last: h.after });
  }
  const edges = new Map<string, EdgeChange>();
  for (const ev of [...events].sort((a, b) => a.e - b.e)) {
    planFor(ev.r);
    for (const [list, present] of [[ev.d?.added ?? [], true], [ev.d?.removed ?? [], false]] as const) {
      for (const e of list) {
        const x = edges.get(edgeKey(e));
        // The latest event carrying an edge is the one the person edited (a backlink edit writes the forward
        // record's event first).
        if (x) { x.finally = present; x.initiator = ev.r; }
        else edges.set(edgeKey(e), { ...e, initially: !present, finally: present, initiator: ev.r });
      }
    }
  }
  for (const e of edges.values()) if (e.initially !== e.finally) planFor(e.initiator).edges.push(e);
  return plans;
}

function isEqual(f: FieldDef | null, a: unknown, b: unknown): boolean {
  const norm = (v: unknown) => (v === undefined || v === null ? (f?.type === "checkbox" ? false : null) : v);
  // JSONB can reorder the keys of a stored date range.
  return isDeepStrictEqual(norm(a), norm(b));
}

function labelOf(events: EntryEvent[], shown: Map<Id, string>): UndoLabel {
  const kinds = new Set(events.map((e) => e.k));
  const only = kinds.size === 1 ? [...kinds][0]! : null;
  const action = kinds.has("created") ? "create" : only === "stage_changed" ? "stage move" : only === "reordered" ? "move" : only === "moved_board" ? "board move"
    : only === "archived" ? "archive" : only === "restored" ? "restore"
    : only === "linked" ? "link" : only === "unlinked" ? "unlink" : "edit";
  const recs = [...new Set(events.map((e) => e.r))];
  const target = recs.length === 1 ? shown.get(recs[0]!) ?? "a record" : `${recs.length} records`;
  return { action, target };
}

const removed = (direction: UndoDirection) =>
  new DomainError("validation", `A field this change touched has been removed, so it can't be ${direction === "undo" ? "undone" : "redone"}.`);

const ATTR_NAMES: Record<string, string> = { title: "Title", archived_at: "Archived", rank: "Place in the board", board_id: "Board", client_hidden: "Hidden from its client" };

/**
 * Inside the caller's command transaction. In a savepoint: on a conflict it is rolled back whole and the
 * conflict list returned; any refusal is thrown and changes nothing.
 */
export async function undoLast(ctx: CommandContext, opts: { direction?: UndoDirection; choices?: Record<string, ConflictChoice> } = {}): Promise<UndoOutcome> {
  const direction = opts.direction ?? "undo";
  const top = await lockTop(ctx.tx, ctx.actor.principal.id, direction);
  if (!top) return { status: "empty", direction };
  const outcome = await apply(ctx, top, direction, opts.choices ?? {}, false);
  if (outcome.status !== "done") return outcome;
  await ctx.tx.execute(sql`UPDATE undo_entry SET state = ${direction === "undo" ? "undone" : "done"} WHERE id = ${outcome.entryId}`);
  return outcome;
}

export const NOT_UNDOABLE_HERE = "That change can't be undone from here any more.";

/**
 * One of the person's own entries, made in the last PANEL_UNDO_DAYS days and still on their stack,
 * wherever it is. The undo is a NEW entry on top and the undone one leaves the stack, so it can't be
 * undone twice; the redo stack is cleared. Another person's entry, or one out of the window, is refused
 * like an unknown one.
 */
export async function undoEntry(ctx: CommandContext, input: { entryId: number; choices?: Record<string, ConflictChoice> }): Promise<UndoOutcome> {
  const entry = Number.isSafeInteger(input.entryId) ? await one<{ id: string; events: EntryEvent[] }>(ctx.tx, sql`
    SELECT id::text, events FROM undo_entry
    WHERE id = ${input.entryId} AND principal_id = ${ctx.actor.principal.id} AND state = 'done'
      AND created_at > now() - make_interval(days => ${PANEL_UNDO_DAYS})
    FOR UPDATE`) : null;
  if (!entry) throw new DomainError("not_found", NOT_UNDOABLE_HERE);
  const outcome = await apply(ctx, entry, "undo", input.choices ?? {}, true);
  if (outcome.status === "done") await ctx.tx.execute(sql`DELETE FROM undo_entry WHERE id = ${outcome.entryId}`);
  return outcome;
}

async function apply(
  ctx: CommandContext, top: { id: string; events: EntryEvent[] }, direction: UndoDirection, choices: Record<string, ConflictChoice>, record: boolean,
): Promise<Exclude<UndoOutcome, { status: "empty" }>> {
  const me = ctx.actor.principal.id;
  const entryId = Number(top.id);
  const events = await without(ctx.tx, top.events);
  const plans = await planOf(ctx.tx, me, events);
  const shown = new Map<Id, string>();
  const restored: Id[] = [];

  try {
    await ctx.tx.transaction(async (sp) => {
      const replay: Edge[] = [];
      replaying.set(sp, replay);
      if (record) recordedReplays.add(sp);
      const c: CommandContext = { ...ctx, tx: sp };
      const conflicts: UndoConflict[] = [];
      const created = new Map(events.filter((e) => e.k === "created").map((e) => [e.r, e.e]));
      for (const recordId of [...plans.keys()].sort()) {
        if (created.has(recordId)) await uncreate(c, recordId, created.get(recordId)!, direction, choices, conflicts, shown, restored);
        else await compensate(c, recordId, plans.get(recordId)!, direction, choices, conflicts, replay, shown, restored);
      }
      if (conflicts.length) throw new ConflictSignal(conflicts);
    });
  } catch (e) {
    if (e instanceof ConflictSignal) return { status: "conflict", direction, entryId, label: labelOf(events, shown), conflicts: e.conflicts };
    throw e;
  }
  // Undoing a background batch that is still running stops it, so the rest doesn't go on applying
  // (lib/ui/bulk.ts takes the entry lock first).
  if (direction === "undo")
    await ctx.tx.execute(sql`
      UPDATE bulk_job SET status = 'failed', failure = ${BATCH_UNDONE}, updated_at = now(), finished_at = now()
      WHERE undo_entry_id = ${entryId} AND status = 'running'`);
  return { status: "done", direction, entryId, label: labelOf(events, shown), recordIds: [...plans.keys()], bookingClash: await bookingClash(ctx.tx, ctx.actor, restored) };
}

/** For an entry that can no longer be undone, so the next press reaches the one below. */
export async function discardTop(ctx: CommandContext, direction: UndoDirection): Promise<boolean> {
  const top = await lockTop(ctx.tx, ctx.actor.principal.id, direction);
  if (!top) return false;
  await ctx.tx.execute(sql`DELETE FROM undo_entry WHERE id = ${Number(top.id)}`);
  return true;
}

/**
 * When someone else has changed the record since it was made, archiving it would sweep their work away
 * unasked, so that is a conflict on "Archived".
 */
async function uncreate(
  ctx: CommandContext, recordId: Id, createdEvent: number, direction: UndoDirection, choices: Record<string, ConflictChoice>,
  conflicts: UndoConflict[], shown: Map<Id, string>, restored: Id[],
): Promise<void> {
  const { rec } = await lockForWrite(ctx, recordId);
  shown.set(recordId, rec.row.displayId);
  if (direction === "undo" && !rec.row.archivedAt) {
    const key = `${recordId}:archived_at`;
    if (choices[key] === "keep") return;
    if (choices[key] !== "overwrite") {
      const since = await one<{ id: string }>(ctx.tx, sql`
        SELECT id::text FROM record_event WHERE record_id = ${recordId} AND id > ${createdEvent}
          AND principal_id <> ${ctx.actor.principal.id} AND cause = 'command' LIMIT 1`);
      if (since) {
        conflicts.push({ key, recordId, displayId: rec.row.displayId, field: ATTR_NAMES.archived_at!, fieldKey: "archived_at", current: false, wanted: true });
        return;
      }
    }
    await archiveRecord(ctx, { recordId });
  }
  if (direction === "redo" && rec.row.archivedAt) {
    await restoreRecord(ctx, { recordId });
    restored.push(recordId);
  }
}

async function compensate(
  ctx: CommandContext, recordId: Id, plan: Plan, direction: UndoDirection, choices: Record<string, ConflictChoice>,
  conflicts: UndoConflict[], replay: Edge[], shown: Map<Id, string>, restored: Id[],
): Promise<void> {
  const typeId = await typeOfRecord(ctx.tx, ctx.actor.principal.workspaceId, recordId);
  if (!typeId) throw notFound();
  const defs = await loadTypeDefs(ctx.tx, typeId);
  const note = (row: RecordRow) => shown.set(recordId, row.displayId);
  const want = (e: EdgeChange) => (direction === "undo" ? e.initially : e.finally);

  // Lock the row (unreadable is not_found), then compare each field with what the entry left.
  let archive: boolean | null = null;
  let title: string | undefined;
  let rank: string | undefined;
  let board: Id | undefined;
  let hidden: boolean | undefined;
  const set: Record<string, unknown> = {};
  const setFields: FieldDef[] = [];
  // Link fields' edges come from the link delta, so their history rows are skipped.
  const values = [...plan.values.values()].filter((v) => v.attr
    ? v.attr === "title" || v.attr === "archived_at" || v.attr === "rank" || v.attr === "board_id"
      // Hidden because its client or its board changed, it stays hidden.
      || (v.attr === "client_hidden" && !plan.values.has("client_account_id") && !plan.values.has("board_id"))
    : fieldType(defs.fields.find((x) => x.id === v.fieldId)?.type ?? "text").storage !== "link");
  const before = conflicts.length;
  if (values.length) {
    const { rec, scope } = await lockForWrite(ctx, recordId);
    note(rec.row);
    for (const v of values) {
      const f = v.fieldId ? defs.fields.find((x) => x.id === v.fieldId) ?? null : null;
      // A field hidden from the person since is gone for them: never compared, so a conflict can't quote what it
      // holds now.
      if (v.fieldId && (!f || f.archivedAt || scope.rules.hidden.has(f.id))) throw removed(direction);
      const [expected, target] = direction === "undo" ? [v.last, v.first] : [v.first, v.last];
      // A move can leave the very same key on another board.
      if (v.attr === "rank" && (plan.values.has("board_id") ? board === undefined : v.boardId !== rec.row.boardId)) continue;
      const isArchive = v.attr === "archived_at";
      const current = v.attr === "title" ? rec.row.title : v.attr === "rank" ? rec.row.rank : v.attr === "board_id" ? rec.row.boardId
        : v.attr === "client_hidden" ? !!rec.row.clientHidden
        : isArchive ? rec.row.archivedAt !== null : rec.stored.get(f!.id);
      const [exp, tgt] = isArchive ? [expected !== null, target !== null] : [expected, target];
      if (isEqual(f, current, tgt) && !(v.attr === "rank" && board)) continue;
      const key = `${recordId}:${v.fieldId ?? v.attr}`;
      if (!isEqual(f, current, exp) && !isEqual(f, current, tgt)) {
        const choice = choices[key];
        if (choice === "keep") continue;
        if (choice !== "overwrite") {
          // A place is a key nobody reads, so a conflict names it without values.
          conflicts.push({
            key, recordId, displayId: rec.row.displayId, field: f ? f.name : ATTR_NAMES[v.attr!]!, fieldKey: f ? f.key : v.attr!,
            // The conflict's reader may not hold a grant on that board.
            ...(v.attr === "rank" || v.attr === "board_id" ? {} : { current: f ? toApi(defs, f, current) : current, wanted: f ? toApi(defs, f, tgt) : tgt }),
          });
          continue;
        }
      }
      if (isArchive) archive = tgt as boolean;
      else if (v.attr === "title") title = tgt as string;
      else if (v.attr === "rank") rank = tgt as string;
      else if (v.attr === "board_id") board = tgt as Id;
      else if (v.attr === "client_hidden") hidden = tgt as boolean;
      else { set[f!.key] = toApi(defs, f!, tgt); setFields.push(f!); }
    }
  }

  if (conflicts.length > before) return; // Rolled back anyway; ask before doing anything

  // Restore first, then edges and values, archive last: an archived record takes no edits.
  if (archive === false) {
    note(await restoreRecord(ctx, { recordId }));
    restored.push(recordId);
  }
  // Before anything else changes: its place, below, is that board's.
  if (board !== undefined) note(await moveRecordBoard(ctx, { recordId, toBoard: board }));

  // Unlinks before links, so a one-record field is emptied before it is refilled.
  for (const e of [...plan.edges].sort((a, b) => Number(want(a)) - Number(want(b)))) {
    const field = e.from === recordId
      ? defs.fields.find((f) => f.id === e.fieldId)
      : defs.fields.find((f) => f.options.inverseOf === e.fieldId);
    if (!field || field.archivedAt) throw removed(direction);
    const key = `${recordId}:${field.id}`;
    if (choices[key] === "keep") continue;
    const other = e.from === recordId ? e.to : e.from;
    replay.length = 0;
    note(await (want(e) ? linkRecords : unlinkRecords)(ctx, { recordId, field: field.key, targetId: other,
      ...(want(e) && e.type !== undefined ? { type: e.type, lag: e.lag ?? 0 } : {}) }));
    // A one-record link field replaces its edge silently: that edge was someone else's.
    const displaced = replay.filter((x) => edgeKey(x) !== edgeKey(e));
    if (displaced.length && choices[key] !== "overwrite")
      conflicts.push({ key, recordId, displayId: shown.get(recordId) ?? "", field: field.name, fieldKey: field.key });
  }

  if (title !== undefined || setFields.length) {
    const onlyStage = title === undefined && setFields.length === 1 && setFields[0]!.type === "status" && typeof set[setFields[0]!.key] === "string";
    note(onlyStage
      ? await moveRecordStage(ctx, { recordId, statusField: setFields[0]!.key, stage: set[setFields[0]!.key] as string })
      : await updateRecord(ctx, { recordId, ...(title !== undefined ? { title } : {}), set }));
  }
  // An archived record keeps its place, so this goes before an archive.
  if (rank !== undefined) note(await restoreRecordRank(ctx, { recordId, rank }));
  if (hidden !== undefined) note(await showRecordToClient(ctx, { recordId, shown: !hidden }));
  if (archive === true) note(await archiveRecord(ctx, { recordId }));
}
