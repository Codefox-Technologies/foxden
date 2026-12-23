import type { Actor } from "@/lib/access/actor";
import { loadTypeDefs, typeOfRecord } from "@/lib/core/defs";
import { DomainError, notFound } from "@/lib/core/errors";
import {
  archiveRecord, createRecord, linkRecords, moveRecordStage, placeRecord, restoreRecord, showRecordToClient, unlinkRecords, updateRecord,
  type CommandContext, type RecordInput,
} from "@/lib/core/records/commands";
import { lockBoardOrder, type Place } from "@/lib/core/records/order";
import { bookingClash } from "@/lib/core/time/bookings";
import { loadAccessScope } from "@/lib/access/boards";
import { context } from "./board-data";
import { filterValues } from "./paste";
import type { Params } from "./view-state";
import { getRecord } from "@/lib/core/records/read";
import type { Id, RecordRow } from "@/lib/core/types";
import { withReadSnapshot } from "@/lib/db/tx";
import { runCommand, type UiState } from "./run";

/**
 * Each is exactly one record command in its own transaction; nothing here writes a row itself. A status
 * field only ever changes through `moveRecordStage` (entry rules), never `updateRecord`. The version a
 * person was looking at refuses a write only when somebody changed the same field since.
 */
export type RowResult = UiState<RecordRow> & { current?: RecordRow };

/** Through access: an unreadable record comes back without `current`. */
async function withCurrent(actor: Actor, recordId: Id, res: UiState<RecordRow>): Promise<RowResult> {
  if (res.code !== "version_conflict") return res;
  try {
    return { ...res, error: "Someone else changed this record. Showing their version.", current: (await withReadSnapshot((tx) => getRecord(tx, actor, recordId))).record };
  } catch {
    return res;
  }
}

/**
 * `column` is "title" or a field KEY, `value` the API form (a stage KEY for a status field, null to
 * clear).
 */
export async function saveCell(actor: Actor, input: { recordId: Id; expectedVersion: number; column: string; value: unknown }): Promise<RowResult> {
  return withCurrent(actor, input.recordId, await runCommand(actor, (ctx) => writeColumn(ctx, input)));
}

/** A status through moveRecordStage (entry rules); null clears. */
function writeColumn(ctx: CommandContext, input: { recordId: Id; expectedVersion?: number; column: string; value: unknown }): Promise<RecordRow> {
  const { recordId, expectedVersion: seenVersion, column, value } = input;
  if (column === "title") return updateRecord(ctx, { recordId, seenVersion, title: String(value ?? "") });
  return (async () => {
    const typeId = await typeOfRecord(ctx.tx, ctx.actor.principal.workspaceId, recordId);
    if (!typeId) throw notFound();
    const f = (await loadTypeDefs(ctx.tx, typeId)).fields.find((x) => x.key === column);
    if (f?.type === "status" && typeof value === "string") return moveRecordStage(ctx, { recordId, statusField: column, stage: value, seenVersion });
    // Sent as on or off, never as the list they were looking at: others may have voted since.
    if (f?.type === "vote" && Array.isArray(value)) return updateRecord(ctx, { recordId, set: { [column]: value.includes(ctx.actor.principal.id) } });
    return value === null || value === undefined
      ? updateRecord(ctx, { recordId, seenVersion, clear: [column] })
      : updateRecord(ctx, { recordId, seenVersion, set: { [column]: value } });
  })();
}

/** Its order is the sort's. */
export const SORTED_VIEW = "This view is sorted, so its items follow the sort. Clear the sort to put them in your own order.";

/**
 * In ONE command transaction under the board's order lock, taken before anything touches the row. `set`
 * changes the field that groups it first, when it lands in another group or column. A view with a sort of
 * its own is refused.
 */
export async function placeInView(actor: Actor, input: {
  board: string; params: Params; recordId: Id; place: Place; set?: { column: string; value: unknown }; expectedVersion?: number;
}): Promise<RowResult> {
  return withCurrent(actor, input.recordId, await runCommand(actor, async (ctx) => {
    const { board, state } = await context(ctx.tx, actor, input.board, input.params);
    if (state.sort.length) throw new DomainError("validation", SORTED_VIEW);
    await lockBoardOrder(ctx.tx, board.id);
    if (input.set) await writeColumn(ctx, { recordId: input.recordId, expectedVersion: input.expectedVersion, column: input.set.column, value: input.set.value });
    return placeRecord(ctx, { recordId: input.recordId, place: input.place });
  }));
}

export async function moveStage(actor: Actor, input: { recordId: Id; statusField: string; stage: string; expectedVersion?: number }): Promise<RowResult> {
  return withCurrent(actor, input.recordId, await runCommand(actor, (ctx) =>
    moveRecordStage(ctx, { recordId: input.recordId, statusField: input.statusField, stage: input.stage, seenVersion: input.expectedVersion })));
}

/** `params`: the view it is added in, whose filter's values it takes, under any it is given. */
export function createInBoard(actor: Actor, { params, ...input }: RecordInput & { params?: Params }): Promise<UiState<RecordRow>> {
  return runCommand(actor, async (ctx) => {
    if (!params) return createRecord(ctx, input);
    const { defs, state } = await context(ctx.tx, actor, input.board, params);
    return createRecord(ctx, { ...input, values: { ...filterValues(defs, state.filter, actor, await loadAccessScope(ctx.tx, actor)), ...input.values } });
  });
}

/** `bookingClash`: restored, it has its bookings again, and one was booked elsewhere meanwhile. */
export function setArchived(actor: Actor, input: { recordId: Id; archived: boolean }): Promise<UiState<RecordRow & { bookingClash?: string }>> {
  return runCommand(actor, async (ctx) => {
    if (input.archived) return archiveRecord(ctx, { recordId: input.recordId });
    const row = await restoreRecord(ctx, { recordId: input.recordId });
    return { ...row, bookingClash: await bookingClash(ctx.tx, actor, [row.id]) };
  });
}

export function setShownToClient(actor: Actor, input: { recordId: Id; shown: boolean }): Promise<UiState<RecordRow>> {
  return runCommand(actor, (ctx) => showRecordToClient(ctx, input));
}

/**
 * The start and end fields in ONE updateRecord, so a span never lands half-moved. `set` is field key to
 * API value.
 */
export async function setDates(actor: Actor, input: { recordId: Id; expectedVersion: number; set: Record<string, unknown> }): Promise<RowResult> {
  return withCurrent(actor, input.recordId, await runCommand(actor, (ctx) =>
    updateRecord(ctx, { recordId: input.recordId, seenVersion: input.expectedVersion, set: input.set })));
}

/** `recordId` depends on `targetId` through `field`. */
export function setDependency(actor: Actor, input: { recordId: Id; field: string; targetId: Id; linked: boolean; type?: import("@/lib/core/schedule/model").DepType; lag?: number }): Promise<UiState<RecordRow>> {
  const { linked, ...rest } = input;
  return runCommand(actor, (ctx) => (linked ? linkRecords : unlinkRecords)(ctx, rest));
}

/**
 * The stage and the lane's field are ONE updateRecord, so entry rules see both new values and a refused
 * move changes neither. `set` is field key to API value (null clears).
 */
export async function moveCard(actor: Actor, input: { recordId: Id; expectedVersion: number; set: Record<string, unknown> }): Promise<RowResult> {
  const { recordId, expectedVersion } = input;
  const set: Record<string, unknown> = {}, clear: string[] = [];
  for (const [k, v] of Object.entries(input.set)) if (v === null) clear.push(k); else set[k] = v;
  return withCurrent(actor, recordId, await runCommand(actor, (ctx) => updateRecord(ctx, { recordId, seenVersion: expectedVersion, set, clear })));
}
