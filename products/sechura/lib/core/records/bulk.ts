import { visibleDefs } from "@/lib/access/decision";
import { loadAccessScope, readableBoardByKey } from "@/lib/access/boards";
import { isDomainError, DomainError, notFound } from "../errors";
import { loadTypeDefs } from "../defs";
import type { FieldDef, Id, ObjectTypeDef } from "../types";
import { archiveRecord, moveRecordBoard, moveRecordStage, restoreRecord, showRecordToClient, updateRecord, type CommandContext } from "./commands";
import { duplicateRecord, type CopyBudget } from "./duplicate";
import { getRecord } from "./read";

/**
 * NOT a new write path: each record is one call into the record commands, in its own savepoint. A record
 * that fails is rolled back alone and reported; the rest commit together and undo as ONE entry. A record
 * the actor can't read, or not on the batch's board, fails `not_found` in the words of a missing one; a
 * readable one they can't change says `forbidden`.
 */
export type BulkOp =
  /** "title" or a key, to an API value; null clears. A status takes a stage key. */
  | { kind: "set"; field: string; value: unknown }
  /** A people (or person) field: add, remove or replace these people. */
  | { kind: "people"; field: string; mode: "add" | "remove" | "replace"; ids: Id[] }
  | { kind: "shift"; field: string; days: number }
  | { kind: "move_board"; board: string }
  | { kind: "archive" }
  | { kind: "restore" }
  /** Shown to their client, or kept from them. */
  | { kind: "client"; shown: boolean }
  /** `toBoard`/`keepTitle` for a board's copy, `set` for a group's. */
  | { kind: "duplicate"; withUpdates?: boolean; toBoard?: string; keepTitle?: boolean; set?: Record<string, unknown> };

export type RowOutcome =
  | { id: Id; ok: true; newId?: Id }
  | { id: Id; ok: false; code: string; message: string };

/**
 * inline: up to this many run in the request, in one transaction; past it, on the job worker in time-boxed
 * batches
 * confirm: past this many the person confirms first
 * max: the most one batch takes. Its undo is ONE transaction at about 70 ms a record under load, so this
 * keeps it near a minute at worst.
 */
export const BULK_LIMITS = { inline: 100, confirm: 500, max: 1_000 };

export const HIDDEN = "That record doesn't exist or you can't see it.";

export function outcomeOf(id: Id, e: unknown): RowOutcome {
  if (isDomainError(e)) {
    if (e.code === "not_found") return { id, ok: false, code: "not_found", message: HIDDEN };
    if (e.code === "forbidden") return { id, ok: false, code: "forbidden", message: e.message === NO_BATCH_INTO_PRIVATE ? e.message : "You can't change this record." };
    return { id, ok: false, code: e.code, message: e.message };
  }
  throw e;
}

function shiftDate(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function fieldOf(defs: ObjectTypeDef, key: string): FieldDef {
  const f = defs.fields.find((x) => x.key === key && !x.archivedAt);
  if (!f) throw new DomainError("validation", `"${key}" isn't a column of ${defs.name}.`);
  return f;
}

/**
 * A BATCH never moves records from a shared board into a private one, where nobody but its owner could see
 * them again. One at a time, through the card, is allowed.
 */
export const NO_BATCH_INTO_PRIVATE = "A batch can't move records from a shared board into a private one. Move them one at a time, or duplicate them.";

export async function applyOne(ctx: CommandContext, boardId: Id, id: Id, op: BulkOp, budget?: CopyBudget, startedAt?: number): Promise<RowOutcome> {
  // Read first: an unreadable record, or one on another board, is not_found before anything else is said.
  const scope = await loadAccessScope(ctx.tx, ctx.actor);
  const view = await getRecord(ctx.tx, ctx.actor, id, scope);
  if (view.record.boardId !== boardId) throw notFound();
  const rec = view.record;
  // A value put over the old one: only over the one that was there when the batch began.
  const seenVersion = op.kind === "set" || (op.kind === "people" && op.mode === "replace") ? startedAt : undefined;
  switch (op.kind) {
    case "archive": await archiveRecord(ctx, { recordId: id }); return { id, ok: true };
    case "restore": await restoreRecord(ctx, { recordId: id }); return { id, ok: true };
    case "client": await showRecordToClient(ctx, { recordId: id, shown: op.shown }); return { id, ok: true };
    case "move_board": {
      // Any board the mover can't read is moveRecordBoard's not_found.
      const to = readableBoardByKey(scope, op.board);
      if (to && to.visibility === "private" && view.board.visibility !== "private") throw new DomainError("forbidden", NO_BATCH_INTO_PRIVATE);
      await moveRecordBoard(ctx, { recordId: id, toBoard: op.board });
      return { id, ok: true };
    }
    case "duplicate": {
      const d = await duplicateRecord(ctx, { recordId: id, withUpdates: op.withUpdates, board: op.toBoard, keepTitle: op.keepTitle, set: op.set, budget });
      return { id, ok: true, newId: d.record.id };
    }
    default: break;
  }
  if (op.field === "title") {
    if (op.kind !== "set") throw new DomainError("validation", "Only a value can be set on the title.");
    await updateRecord(ctx, { recordId: id, seenVersion, title: String(op.value ?? "") });
    return { id, ok: true };
  }
  const defs = await loadTypeDefs(ctx.tx, rec.objectTypeId);
  const f = fieldOf(visibleDefs(scope, defs), op.field);
  let value: unknown;
  if (op.kind === "set") value = op.value;
  else if (op.kind === "people") {
    if (f.type !== "people" && f.type !== "person") throw new DomainError("validation", `${f.name} isn't a people column.`);
    if (f.type === "person") value = op.mode === "remove" ? (op.ids.includes(rec.values[f.key] as Id) ? null : rec.values[f.key] ?? null) : op.ids[0] ?? null;
    else {
      const cur = (rec.values[f.key] as Id[] | null) ?? [];
      value = op.mode === "replace" ? op.ids : op.mode === "add" ? [...cur, ...op.ids.filter((x) => !cur.includes(x))] : cur.filter((x) => !op.ids.includes(x));
    }
  } else {
    const cur = rec.values[f.key];
    if (cur === null || cur === undefined) throw new DomainError("validation", `${f.name} is empty, so there is no date to shift.`);
    if (f.type === "date") value = shiftDate(cur as string, op.days);
    else if (f.type === "datetime") value = new Date(new Date(cur as string).getTime() + op.days * 86_400_000).toISOString();
    else if (f.type === "date_range") { const r = cur as { start: string; end: string }; value = { start: shiftDate(r.start, op.days), end: shiftDate(r.end, op.days) }; }
    else throw new DomainError("validation", `${f.name} isn't a date column.`);
  }
  // A relative edit was calculated from this version, before the write lock.
  const expectedVersion = op.kind === "set" ? undefined : rec.version;
  if (f.type === "status" && typeof value === "string") await moveRecordStage(ctx, { recordId: id, statusField: f.key, stage: value, seenVersion });
  else if (value === null || value === undefined) await updateRecord(ctx, { recordId: id, expectedVersion, seenVersion, clear: [f.key] });
  else await updateRecord(ctx, { recordId: id, expectedVersion, seenVersion, set: { [f.key]: value } });
  return { id, ok: true };
}

/**
 * One outcome per id, in order. Stops early only if `deadline` passes, so the caller can carry on in a
 * fresh transaction. `budget`: how many records a duplicate may still create, sub-items included; a copy
 * that would overrun it is refused alone and gives its share back. `startedAt`: each record's version when a
 * background batch began, so a value somebody sets while it runs is kept, and reported.
 */
export async function bulkApply(ctx: CommandContext, boardId: Id, ids: Id[], op: BulkOp, opts: { deadline?: number; budget?: CopyBudget; startedAt?: ReadonlyMap<Id, number> } = {}): Promise<RowOutcome[]> {
  const out: RowOutcome[] = [];
  for (const id of ids) {
    if (opts.deadline !== undefined && out.length > 0 && Date.now() > opts.deadline) break;
    const left = opts.budget?.left;
    try {
      out.push(await ctx.tx.transaction((sp) => applyOne({ ...ctx, tx: sp }, boardId, id, op, opts.budget, opts.startedAt?.get(id))));
    } catch (e) {
      if (opts.budget && left !== undefined) opts.budget.left = left; // rolled back: nothing was created
      const o = outcomeOf(id, e);
      out.push(!o.ok && o.code === "version_conflict" ? { ...o, message: "Somebody changed it while this ran, so theirs was kept." } : o);
    }
  }
  return out;
}
