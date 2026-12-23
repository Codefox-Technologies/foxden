"use server";

import { z } from "zod/v3";
import { ENTITY_KEY_RE } from "@/lib/config/keys";
import { requirePageActor } from "@/lib/auth/page";
import { withReadSnapshot } from "@/lib/db/tx";
import type { Id } from "@/lib/core/types";
import type { ListResult } from "@/lib/core/query/list";
import type { KanbanColumn } from "@/lib/ui/board-data";
import type { Cover } from "@/lib/ui/covers";
import { loadGalleryPage } from "@/lib/ui/gallery";
import { boardFiles, type BoardFiles } from "@/lib/ui/file-gallery";
import { moveCard, type RowResult } from "@/lib/ui/record-actions";
import { toUiError, type UiState } from "@/lib/ui/run";
import { loadLane, loadLaneCell } from "@/lib/ui/swimlanes";

const KEY = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
/** A board key may be a template install's, `tpl.<namespace>.<key>`. */
const BOARD = z.string().regex(ENTITY_KEY_RE);
const ID = z.string().uuid();
const PARAMS = z.record(z.string(), z.string().max(8000));
const CURSOR = z.string().max(4000);
/** How many rows a re-read asks for past the first page (absent: one page). */
const WANT = z.number().int().min(1).max(2_000).optional();
const GROUP_KEY = z.union([z.string().max(500), z.number(), z.boolean(), z.null()]);
const BAD = { error: "That request wasn't understood." } as const;

type WithCovers<T> = T & { covers: Record<Id, Cover> };

async function read<T>(fn: () => Promise<T>): Promise<UiState<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof z.ZodError) return BAD;
    return toUiError(e);
  }
}

/** `groupKey` absent: the whole gallery's next page. */
export async function loadGalleryPageAction(board: string, params: Record<string, string>, cursor: string | null, groupKey?: unknown, want?: number): Promise<UiState<WithCovers<ListResult>>> {
  const actor = await requirePageActor();
  return read(() => withReadSnapshot((tx) => loadGalleryPage(tx, actor, BOARD.parse(board), PARAMS.parse(params),
    cursor === null ? null : CURSOR.parse(cursor), groupKey === undefined ? undefined : GROUP_KEY.parse(groupKey), WANT.parse(want))));
}

export async function loadLaneAction(board: string, params: Record<string, string>, laneKey: unknown): Promise<UiState<{ columns: KanbanColumn[]; covers: Record<Id, Cover> }>> {
  const actor = await requirePageActor();
  return read(() => withReadSnapshot((tx) => loadLane(tx, actor, BOARD.parse(board), PARAMS.parse(params), GROUP_KEY.parse(laneKey))));
}

export async function loadLaneCellAction(board: string, params: Record<string, string>, laneKey: unknown, stageId: string | null, cursor: string, want?: number): Promise<UiState<WithCovers<ListResult>>> {
  const actor = await requirePageActor();
  return read(() => withReadSnapshot((tx) => loadLaneCell(tx, actor, BOARD.parse(board), PARAMS.parse(params), GROUP_KEY.parse(laneKey),
    stageId === null ? null : ID.parse(stageId), CURSOR.parse(cursor), WANT.parse(want))));
}

export async function moveCardAction(input: unknown): Promise<RowResult> {
  const p = z.object({
    recordId: ID, expectedVersion: z.number().int().positive(),
    set: z.record(KEY, z.union([z.string().max(200), z.boolean(), z.null()])).refine((o) => Object.keys(o).length >= 1 && Object.keys(o).length <= 2),
  }).safeParse(input);
  if (!p.success) return BAD;
  return moveCard(await requirePageActor(), p.data);
}

export async function boardFilesAction(key: string, before: Id | null): Promise<UiState<BoardFiles>> {
  const actor = await requirePageActor();
  return read(() => withReadSnapshot((tx) => boardFiles(tx, actor, BOARD.parse(key), before === null ? null : z.string().uuid().parse(before))));
}
