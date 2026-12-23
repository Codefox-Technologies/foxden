"use server";

import { z } from "zod/v3";
import { ENTITY_KEY_RE } from "@/lib/config/keys";
import { DEP_TYPES, LAG_MAX } from "@/lib/core/schedule/model";
import { requirePageActor } from "@/lib/auth/page";
import { withReadSnapshot } from "@/lib/db/tx";
import type { RecordRow } from "@/lib/core/types";
import type { ListResult } from "@/lib/core/query/list";
import { VIEW_KINDS, type BoardView, type ViewKind } from "@/lib/core/views/types";
import { loadCalendarRange, loadChildCounts, loadKanbanColumn, loadMoreRows, loadRowsById, loadRowsByNumber, loadSectionRows, loadSectionTails, loadTimelinePage } from "@/lib/ui/board-data";
import { loadChildren, type ChildPage, type Children } from "@/lib/ui/subitems";
import { createInBoard, moveStage, placeInView, saveCell, setArchived, setDates, setDependency, setShownToClient, type RowResult } from "@/lib/ui/record-actions";
import type { CalendarData, TimelineData } from "@/lib/ui/view-data";
import { publishForm, setFormEmbed, submitForm, unpublishForm, type FormLinkInfo } from "@/lib/ui/forms";
import { loadRecordCard, type RecordCardData } from "@/lib/ui/record-card";
import { applyReschedule, previewReschedule, type ReschedulePlan } from "@/lib/core/schedule/plan";
import { inspectTimeline, type Comparison } from "@/lib/core/schedule/baselines";
import { runCommand, toUiError, type UiState } from "@/lib/ui/run";
import { deletePersonalView, lockView, publishPersonalView, renamePersonalView, savePersonalView, saveView } from "@/lib/ui/views";
import { addAbsence, deleteAbsence, moveJob, saveCapacity } from "@/lib/ui/schedule-actions";
import { changeUpdate, fileVersions, findMentionable, loadCardExtras, markSeen, postComment, restoreVersion, setFollowing, updateHistory, type CardExtras } from "@/lib/ui/card-extras";
import type { FileVersions, FileView } from "@/lib/core/card/files";
import type { RevisionView } from "@/lib/core/card/updates";
import type { CommentView, MentionCandidate } from "@/lib/core/card/comments";
import { runUndo, skipUndo, type UndoResult } from "@/lib/ui/undo";
import { searchRecords } from "@/lib/core/search/search";
import { editLink, linkList, linkTargetsById, searchLinkTargets, type LinkCell, type LinkChip } from "@/lib/ui/link-cells";

/**
 * A layout is not an auth boundary: every action resolves its actor from the session itself and validates its
 * input shape. Nothing here touches a table.
 */
const VIEW_KIND = z.enum(VIEW_KINDS as unknown as [ViewKind, ...ViewKind[]]);
const KEY = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
/** A board key may be a template install's, `tpl.<namespace>.<key>`. */
const BOARD = z.string().regex(ENTITY_KEY_RE);
const ID = z.string().uuid();
const PARAMS = z.record(z.string(), z.string().max(8000));
const CURSOR = z.string().max(4000);
/** How many rows a re-read asks for past the first page (absent: one page). */
const WANT = z.number().int().min(1).max(2_000).optional();
const BAD = { error: "That request wasn't understood." } as const;

export async function saveCellAction(input: unknown): Promise<RowResult> {
  const p = z.object({ recordId: ID, expectedVersion: z.number().int().positive(), column: z.union([KEY, z.literal("title")]), value: z.unknown() }).safeParse(input);
  if (!p.success) return BAD;
  return saveCell(await requirePageActor(), { ...p.data, value: p.data.value ?? null });
}

export async function moveStageAction(input: unknown): Promise<RowResult> {
  const p = z.object({ recordId: ID, statusField: KEY, stage: KEY, expectedVersion: z.number().int().positive().optional() }).safeParse(input);
  if (!p.success) return BAD;
  return moveStage(await requirePageActor(), p.data);
}

export async function createRecordAction(input: unknown): Promise<UiState<RecordRow>> {
  const p = z.object({ board: BOARD, title: z.string().trim().min(1, "Give it a title.").max(500), values: z.record(KEY, z.unknown()).optional(), parentId: ID.optional(),
    place: z.enum(["top", "bottom"]).optional(), params: PARAMS.optional() }).safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? BAD.error };
  return createInBoard(await requirePageActor(), p.data);
}

export async function placeRecordAction(input: unknown): Promise<RowResult> {
  const p = z.object({
    board: BOARD, params: PARAMS, recordId: ID,
    place: z.union([z.object({ before: ID }).strict(), z.object({ after: ID }).strict(), z.object({ to: z.enum(["top", "bottom"]) }).strict()]),
    set: z.object({ column: KEY, value: z.unknown() }).optional(), expectedVersion: z.number().int().positive().optional(),
  }).safeParse(input);
  if (!p.success) return BAD;
  const { set, ...rest } = p.data;
  return placeInView(await requirePageActor(), { ...rest, ...(set ? { set: { column: set.column, value: set.value ?? null } } : {}) });
}

export async function setArchivedAction(input: unknown): Promise<UiState<RecordRow & { bookingClash?: string }>> {
  const p = z.object({ recordId: ID, archived: z.boolean() }).safeParse(input);
  if (!p.success) return BAD;
  return setArchived(await requirePageActor(), p.data);
}

export async function setShownToClientAction(input: unknown): Promise<UiState<RecordRow>> {
  const p = z.object({ recordId: ID, shown: z.boolean() }).strict().safeParse(input);
  if (!p.success) return BAD;
  return setShownToClient(await requirePageActor(), p.data);
}

export async function loadRecordCardAction(recordId: string): Promise<UiState<RecordCardData>> {
  const p = ID.safeParse(recordId);
  if (!p.success) return { error: "That record doesn't exist or you can't see it.", code: "not_found" };
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await withReadSnapshot((tx) => loadRecordCard(tx, actor, p.data)) };
  } catch (e) {
    return toUiError(e);
  }
}

export async function loadRowsAction(board: string, params: Record<string, string>, cursor: string, want?: number): Promise<UiState<ListResult>> {
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await withReadSnapshot((tx) => loadMoreRows(tx, actor, BOARD.parse(board), PARAMS.parse(params), CURSOR.parse(cursor), WANT.parse(want))) };
  } catch (e) {
    return toUiError(e);
  }
}

export async function loadSectionRowsAction(board: string, params: Record<string, string>, groupKey: unknown, cursor: string | null): Promise<UiState<ListResult & { childCounts: Record<string, number> }>> {
  const actor = await requirePageActor();
  try {
    const key = z.union([z.string().max(500), z.number(), z.boolean(), z.null()]).parse(groupKey);
    return { ok: true, data: await withReadSnapshot((tx) => loadSectionRows(tx, actor, BOARD.parse(board), PARAMS.parse(params), key, cursor === null ? null : CURSOR.parse(cursor))) };
  } catch (e) {
    if (e instanceof z.ZodError) return BAD;
    return toUiError(e);
  }
}

export async function loadSectionTailsAction(board: string, params: Record<string, string>, tails: unknown): Promise<UiState<Array<ListResult & { childCounts: Record<string, number> }>>> {
  const actor = await requirePageActor();
  try {
    const asks = z.array(z.object({ key: z.union([z.string().max(500), z.number(), z.boolean(), z.null()]), cursor: CURSOR.nullable(), want: WANT.unwrap() }).strict()).min(1).max(200).parse(tails);
    return { ok: true, data: await withReadSnapshot((tx) => loadSectionTails(tx, actor, BOARD.parse(board), PARAMS.parse(params), asks)) };
  } catch (e) {
    if (e instanceof z.ZodError) return BAD;
    return toUiError(e);
  }
}

export async function loadChildCountsAction(board: string, recordIds: string[]): Promise<UiState<Record<string, number>>> {
  const actor = await requirePageActor();
  try {
    const ids = z.array(ID).max(200).parse(recordIds);
    return { ok: true, data: await withReadSnapshot((tx) => loadChildCounts(tx, actor, BOARD.parse(board), ids)) };
  } catch (e) {
    if (e instanceof z.ZodError) return BAD;
    return toUiError(e);
  }
}

export async function loadChildrenAction(recordId: string, after?: ChildPage): Promise<UiState<Children>> {
  const page = z.object({ typeId: ID, cursor: z.string().min(1).max(8192) }).optional().safeParse(after);
  if (!page.success) return BAD;
  const p = ID.safeParse(recordId);
  if (!p.success) return { error: "That record doesn't exist or you can't see it.", code: "not_found" };
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await withReadSnapshot((tx) => loadChildren(tx, actor, p.data, page.data)) };
  } catch (e) {
    return toUiError(e);
  }
}

/** Live updates: the table rows among these record numbers, as the view shows them now (absent = gone from the view). */
export async function loadLiveRowsAction(board: string, params: Record<string, string>, numbers: number[]): Promise<UiState<RecordRow[]>> {
  const actor = await requirePageActor();
  try {
    const nums = z.array(z.number().int().positive()).max(200).parse(numbers);
    return { ok: true, data: await withReadSnapshot((tx) => loadRowsByNumber(tx, actor, BOARD.parse(board), PARAMS.parse(params), nums)) };
  } catch (e) {
    if (e instanceof z.ZodError) return BAD;
    return toUiError(e);
  }
}

/** Rows the table hasn't loaded that a live change named, by id, through the view's query. */
export async function loadLiveRowsByIdAction(board: string, params: Record<string, string>, ids: string[]): Promise<UiState<RecordRow[]>> {
  const actor = await requirePageActor();
  try {
    const list = z.array(ID).max(200).parse(ids);
    return { ok: true, data: await withReadSnapshot((tx) => loadRowsById(tx, actor, BOARD.parse(board), PARAMS.parse(params), list)) };
  } catch (e) {
    if (e instanceof z.ZodError) return BAD;
    return toUiError(e);
  }
}

/** Readable records only. */
export async function searchLinkTargetsAction(input: unknown): Promise<UiState<LinkChip[]>> {
  const q = z.string().max(200);
  const p = z.union([z.object({ recordId: ID, field: KEY, q }).strict(), z.object({ board: BOARD, field: KEY, q }).strict()]).safeParse(input);
  if (!p.success) return BAD;
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await withReadSnapshot((tx) => searchLinkTargets(tx, actor, p.data)) };
  } catch (e) {
    return toUiError(e);
  }
}

/** Readable records only; any other is absent. */
export async function linkTargetsByIdAction(input: unknown): Promise<UiState<LinkChip[]>> {
  const p = z.object({ board: BOARD, field: KEY, ids: z.array(ID).max(20) }).strict().safeParse(input);
  if (!p.success) return BAD;
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await withReadSnapshot((tx) => linkTargetsById(tx, actor, p.data)) };
  } catch (e) {
    return toUiError(e);
  }
}

/** Readable records only. The cell itself carries only its first few. */
export async function linkListAction(input: unknown): Promise<UiState<LinkCell>> {
  const p = z.object({ recordId: ID, field: KEY }).strict().safeParse(input);
  if (!p.success) return BAD;
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await withReadSnapshot((tx) => linkList(tx, actor, p.data)) };
  } catch (e) {
    return toUiError(e);
  }
}

export async function editLinkAction(input: unknown): Promise<UiState<RecordRow>> {
  const p = z.object({ recordId: ID, field: KEY, targetId: ID, add: z.boolean() }).strict().safeParse(input);
  if (!p.success) return BAD;
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await editLink(actor, p.data) };
  } catch (e) {
    return toUiError(e);
  }
}

export async function loadColumnAction(board: string, params: Record<string, string>, stageId: string | null, cursor: string, want?: number): Promise<UiState<Awaited<ReturnType<typeof loadKanbanColumn>>>> {
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await withReadSnapshot((tx) => loadKanbanColumn(tx, actor, BOARD.parse(board), PARAMS.parse(params), stageId === null ? null : ID.parse(stageId), CURSOR.parse(cursor), WANT.parse(want))) };
  } catch (e) {
    return toUiError(e);
  }
}

export async function saveViewAction(input: unknown): Promise<UiState<BoardView>> {
  const p = z.object({
    board: BOARD, key: KEY, name: z.string().trim().min(1).max(200), kind: VIEW_KIND,
    definition: z.record(z.string(), z.unknown()), personal: z.boolean().optional(), createOnly: z.boolean().optional(),
  }).safeParse(input);
  if (!p.success) return BAD;
  return saveView(await requirePageActor(), p.data);
}

/** Save the current state as a new personal view (any reader; no approval). */
export async function savePersonalViewAction(input: unknown): Promise<UiState<BoardView>> {
  const p = z.object({
    board: BOARD, name: z.string().trim().min(1).max(200), kind: VIEW_KIND, definition: z.record(z.string(), z.unknown()),
  }).safeParse(input);
  if (!p.success) return BAD;
  return savePersonalView(await requirePageActor(), p.data);
}

export async function renamePersonalViewAction(input: unknown): Promise<UiState<BoardView>> {
  const p = z.object({ board: BOARD, key: KEY, name: z.string().trim().min(1).max(200) }).safeParse(input);
  if (!p.success) return BAD;
  return renamePersonalView(await requirePageActor(), p.data);
}

export async function deletePersonalViewAction(input: unknown): Promise<UiState<null>> {
  const p = z.object({ board: BOARD, key: KEY }).safeParse(input);
  if (!p.success) return BAD;
  return deletePersonalView(await requirePageActor(), p.data);
}

export async function publishPersonalViewAction(input: unknown): Promise<UiState<BoardView>> {
  const p = z.object({ board: BOARD, key: KEY }).safeParse(input);
  if (!p.success) return BAD;
  return publishPersonalView(await requirePageActor(), p.data);
}

/** Lock or unlock a shared view (the board's owner or an admin). */
export async function lockViewAction(input: unknown): Promise<UiState<BoardView>> {
  const p = z.object({ board: BOARD, key: KEY, locked: z.boolean() }).safeParse(input);
  if (!p.success) return BAD;
  return lockView(await requirePageActor(), p.data);
}

const DATE_VALUE = z.union([z.string().max(40), z.object({ start: z.string().max(40), end: z.string().max(40) }).strict(), z.null()]);

export async function loadCalendarAction(board: string, params: Record<string, string>, from: string, to: string): Promise<UiState<CalendarData>> {
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await withReadSnapshot((tx) => loadCalendarRange(tx, actor, BOARD.parse(board), PARAMS.parse(params), DAY.parse(from), DAY.parse(to))) };
  } catch (e) {
    return toUiError(e);
  }
}

/** Lane SP: the timeline's rows after `cursor`, up to `want` (it loads as it scrolls). */
export async function loadTimelineAction(board: string, params: Record<string, string>, cursor: string, want: number): Promise<UiState<TimelineData>> {
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await withReadSnapshot((tx) => loadTimelinePage(tx, actor, BOARD.parse(board), PARAMS.parse(params), CURSOR.parse(cursor), z.number().int().parse(want))) };
  } catch (e) {
    return toUiError(e);
  }
}

export async function setDatesAction(input: unknown): Promise<RowResult> {
  const p = z.object({ recordId: ID, expectedVersion: z.number().int().positive(), set: z.record(KEY, DATE_VALUE).refine((o) => Object.keys(o).length >= 1 && Object.keys(o).length <= 2) }).safeParse(input);
  if (!p.success) return BAD;
  return setDates(await requirePageActor(), p.data);
}

const SHIFT = z.object({
  board: BOARD, recordId: ID, expectedVersion: z.number().int().positive(),
  set: z.record(KEY, DATE_VALUE).refine((o) => Object.keys(o).length >= 1 && Object.keys(o).length <= 2),
});

export async function previewScheduleAction(input: unknown): Promise<UiState<ReschedulePlan>> {
  const p = SHIFT.safeParse(input);
  if (!p.success) return { ...BAD, ok: false as const };
  const actor = await requirePageActor();
  try {
    return { ok: true as const, data: await withReadSnapshot((tx) => previewReschedule(tx, actor, p.data)) };
  } catch (e) {
    return toUiError(e);
  }
}

export async function applyScheduleAction(input: unknown): Promise<RowResult> {
  const p = SHIFT.extend({ signature: z.string().length(32) }).safeParse(input);
  if (!p.success) return BAD;
  return runCommand(await requirePageActor(), async (ctx) => {
    const { rows } = await applyReschedule(ctx, p.data);
    return rows.find((r) => r.id === p.data.recordId)!;
  });
}

export async function compareTimelineAction(input: unknown): Promise<UiState<Comparison>> {
  const p = z.object({
    board: BOARD, start: KEY, end: KEY.nullable(), dependency: KEY.nullable(),
    compare: z.boolean(), save: z.boolean(), critical: z.boolean(),
  }).safeParse(input);
  if (!p.success) return BAD;
  const actor = await requirePageActor();
  if (p.data.save) return runCommand(actor, (ctx) => inspectTimeline(ctx.tx, actor, p.data));
  try {
    return { ok: true, data: await withReadSnapshot((tx) => inspectTimeline(tx, actor, p.data)) };
  } catch (e) {
    return toUiError(e);
  }
}

export async function setDependencyAction(input: unknown): Promise<UiState<RecordRow>> {
  const p = z.object({ recordId: ID, field: KEY, targetId: ID, linked: z.boolean(), type: z.enum(DEP_TYPES).optional(), lag: z.number().int().min(-LAG_MAX).max(LAG_MAX).optional() }).safeParse(input);
  if (!p.success) return BAD;
  return setDependency(await requirePageActor(), p.data);
}

export async function submitFormAction(input: unknown): Promise<UiState<{ id: string; displayId: string }>> {
  const p = z.object({ board: BOARD, view: KEY, title: z.string().max(500), values: z.record(KEY, z.unknown()) }).safeParse(input);
  if (!p.success) return BAD;
  return submitForm(await requirePageActor(), p.data);
}

export async function setFormEmbedAction(input: unknown): Promise<UiState<FormLinkInfo>> {
  const p = z.object({ board: BOARD, view: KEY, embedOrigins: z.array(z.string().max(300)).max(10), embedAny: z.boolean() }).safeParse(input);
  if (!p.success) return BAD;
  return setFormEmbed(await requirePageActor(), p.data);
}

export async function publishFormAction(input: unknown): Promise<UiState<{ token: string }>> {
  const p = z.object({ board: BOARD, view: KEY }).safeParse(input);
  if (!p.success) return BAD;
  return publishForm(await requirePageActor(), p.data);
}

export async function unpublishFormAction(input: unknown): Promise<UiState<null>> {
  const p = z.object({ board: BOARD, view: KEY }).safeParse(input);
  if (!p.success) return BAD;
  return unpublishForm(await requirePageActor(), p.data);
}

export async function loadCardExtrasAction(recordId: string, looking = false): Promise<UiState<CardExtras>> {
  const p = ID.safeParse(recordId);
  if (!p.success) return { error: "That record doesn't exist or you can't see it.", code: "not_found" };
  const actor = await requirePageActor();
  try {
    // Loading the card's updates counts as opening them. Its own short transaction before the read; an unreadable
    // record answers not_found from the read below.
    await markSeen(actor, p.data, looking === true);
    return { ok: true, data: await withReadSnapshot((tx) => loadCardExtras(tx, actor, p.data)) };
  } catch (e) {
    return toUiError(e);
  }
}

export async function commentAction(input: unknown): Promise<UiState<CommentView>> {
  const p = z.object({ recordId: ID, body: z.string().max(20_000), visibility: z.enum(["internal", "client"]), parentId: ID.optional() }).safeParse(input);
  if (!p.success) return BAD;
  return postComment(await requirePageActor(), p.data);
}

const UPDATE_OP = z.discriminatedUnion("op", [
  z.object({ op: z.literal("edit"), commentId: ID, body: z.string().max(20_000) }),
  z.object({ op: z.literal("delete"), commentId: ID }),
  z.object({ op: z.literal("tick"), commentId: ID, index: z.number().int().min(0).max(10_000), done: z.boolean() }),
  z.object({ op: z.literal("pin"), commentId: ID }),
  z.object({ op: z.literal("unpin"), recordId: ID }),
  z.object({ op: z.literal("react"), commentId: ID, emoji: z.string().max(40) }),
]);

export async function updateAction(input: unknown): Promise<UiState<unknown>> {
  const p = UPDATE_OP.safeParse(input);
  if (!p.success) return BAD;
  return changeUpdate(await requirePageActor(), p.data);
}

/** Gap 4: an update's edit history (admins). */
export async function updateHistoryAction(commentId: string): Promise<UiState<{ current: string | null; revisions: RevisionView[] }>> {
  const p = ID.safeParse(commentId);
  if (!p.success) return BAD;
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await withReadSnapshot((tx) => updateHistory(tx, actor, p.data)) };
  } catch (e) {
    return toUiError(e);
  }
}

export async function mentionCandidatesAction(recordId: string, query: string): Promise<UiState<MentionCandidate[]>> {
  const p = z.object({ recordId: ID, query: z.string().max(200) }).safeParse({ recordId, query });
  if (!p.success) return BAD;
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await withReadSnapshot((tx) => findMentionable(tx, actor, p.data.recordId, p.data.query)) };
  } catch (e) {
    return toUiError(e);
  }
}

export async function setFollowingAction(input: unknown): Promise<UiState<void>> {
  const p = z.object({ recordId: ID, follow: z.boolean() }).safeParse(input);
  if (!p.success) return BAD;
  return setFollowing(await requirePageActor(), p.data);
}

export async function loadFileVersionsAction(fileId: string): Promise<UiState<FileVersions>> {
  const p = ID.safeParse(fileId);
  if (!p.success) return { error: "That file doesn't exist or you can't see it.", code: "not_found" };
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await withReadSnapshot((tx) => fileVersions(tx, actor, p.data)) };
  } catch (e) {
    return toUiError(e);
  }
}

export async function restoreFileVersionAction(input: unknown): Promise<UiState<FileView>> {
  const p = z.object({ fileId: ID }).safeParse(input);
  if (!p.success) return BAD;
  return restoreVersion(await requirePageActor(), p.data);
}

const DIRECTION = z.enum(["undo", "redo"]);

/**
 * Undo (or redo) the person's newest record edit, or the entry `entryId` names; `choices` answers a conflict,
 * per field.
 */
export async function undoAction(input: unknown): Promise<UiState<UndoResult>> {
  const p = z.object({
    direction: DIRECTION,
    choices: z.record(z.string().max(200), z.enum(["keep", "overwrite"])).optional(),
    entryId: z.number().int().positive().optional(),
  }).safeParse(input);
  if (!p.success) return BAD;
  return runUndo(await requirePageActor(), p.data);
}

/** Drops an entry that can no longer be undone (its record is gone from view), so the next press reaches the one below. */
export async function skipUndoAction(direction: unknown): Promise<UiState<boolean>> {
  const p = DIRECTION.safeParse(direction);
  if (!p.success) return BAD;
  return skipUndo(await requirePageActor(), p.data);
}

const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export async function moveJobAction(input: unknown): Promise<UiState<RecordRow>> {
  const p = z.object({
    board: BOARD, view: KEY, recordId: ID, expectedVersion: z.number().int().positive(),
    fromRow: z.union([ID, z.literal("")]).nullable(), toRow: z.union([ID, z.literal("")]),
    day: DAY, hour: z.number().int().min(0).max(23).optional(),
  }).safeParse(input);
  if (!p.success) return BAD;
  return moveJob(await requirePageActor(), p.data);
}

export async function saveCapacityAction(input: unknown): Promise<UiState<unknown>> {
  const p = z.object({ principalId: ID, hours: z.array(z.number()).length(7) }).safeParse(input);
  if (!p.success) return BAD;
  return saveCapacity(await requirePageActor(), p.data);
}

export async function addAbsenceAction(input: unknown): Promise<UiState<unknown>> {
  const p = z.object({ principalId: ID, start: DAY, end: DAY }).safeParse(input);
  if (!p.success) return { error: "Give the absence a first and last day." };
  return addAbsence(await requirePageActor(), p.data);
}

export async function deleteAbsenceAction(absenceId: string): Promise<UiState<void>> {
  const p = ID.safeParse(absenceId);
  if (!p.success) return BAD;
  return deleteAbsence(await requirePageActor(), { absenceId: p.data });
}

/** The same access-checked search as /search. */
export type PaletteHit = { id: string; displayId: string; title: string; where: string; colourKey: string; typeName: string };
export async function paletteSearchAction(term: string): Promise<UiState<PaletteHit[]>> {
  const p = z.string().trim().min(2).max(200).safeParse(term);
  if (!p.success) return { ok: true, data: [] };
  const actor = await requirePageActor();
  try {
    const r = await withReadSnapshot((tx) => searchRecords(tx, actor, { q: p.data, limit: 8 }));
    return { ok: true, data: r.hits.map((h) => ({ id: h.recordId, displayId: h.displayId, title: h.title, where: h.boardName ?? h.typeName, colourKey: h.boardId ?? h.typeId, typeName: h.typeName })) };
  } catch (e) {
    return toUiError(e);
  }
}
