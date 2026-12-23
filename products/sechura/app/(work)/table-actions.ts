"use server";

import { z } from "zod/v3";
import { ENTITY_KEY_RE } from "@/lib/config/keys";
import { requirePageActor } from "@/lib/auth/page";
import { getBulkJob, moveTargets, runBulk, type BulkJobView, type BulkResult } from "@/lib/ui/bulk";
import { pasteCells, type PasteResult } from "@/lib/ui/paste";
import { duplicateBoard, duplicateGroup, duplicateItem, type BoardDuplicate, type DuplicatedItem, type GroupDuplicate } from "@/lib/ui/duplicate";
import type { UiState } from "@/lib/ui/run";

const KEY = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
/** A board key may be a template install's, `tpl.<namespace>.<key>`. */
const BOARD = z.string().regex(ENTITY_KEY_RE);
const ID = z.string().uuid();
const PARAMS = z.record(z.string(), z.string().max(8000));
const GROUP_KEY = z.union([z.string().max(500), z.number(), z.boolean(), z.null()]);
const BAD = { error: "That request wasn't understood." } as const;

const SELECTION = z.union([
  z.object({ ids: z.array(ID).min(1).max(1_000) }).strict(),
  z.object({ all: z.literal(true), group: z.object({ key: GROUP_KEY }).strict().optional() }).strict(),
]);
const OP = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("set"), field: z.union([KEY, z.literal("title")]), value: z.unknown() }).strict(),
  z.object({ kind: z.literal("people"), field: KEY, mode: z.enum(["add", "remove", "replace"]), ids: z.array(ID).max(100) }).strict(),
  z.object({ kind: z.literal("shift"), field: KEY, days: z.number().int().min(-3650).max(3650) }).strict(),
  z.object({ kind: z.literal("move_board"), board: BOARD }).strict(),
  z.object({ kind: z.literal("archive") }).strict(),
  z.object({ kind: z.literal("restore") }).strict(),
  z.object({ kind: z.literal("client"), shown: z.boolean() }).strict(),
  z.object({ kind: z.literal("duplicate"), withUpdates: z.boolean().optional() }).strict(),
]);

export async function bulkAction(input: unknown): Promise<UiState<BulkResult>> {
  const p = z.object({ board: BOARD, params: PARAMS, selection: SELECTION, op: OP, confirmed: z.boolean().optional() }).strict().safeParse(input);
  if (!p.success) return BAD;
  return runBulk(await requirePageActor(), { ...p.data, op: p.data.op.kind === "set" ? { ...p.data.op, value: p.data.op.value ?? null } : p.data.op });
}

export async function bulkJobAction(id: unknown): Promise<UiState<BulkJobView>> {
  const p = ID.safeParse(id);
  if (!p.success) return BAD;
  return getBulkJob(await requirePageActor(), p.data);
}

export async function pasteAction(input: unknown): Promise<UiState<PasteResult>> {
  const p = z.object({
    // Looser than what is accepted: past its limits pasteCells says what they are.
    board: BOARD, params: PARAMS, recordIds: z.array(ID).max(20_000), columns: z.array(z.union([KEY, z.literal("title")])).min(1).max(200),
    grid: z.array(z.array(z.string().max(10_000)).max(200)).min(1).max(20_000),
    group: z.object({ key: GROUP_KEY }).strict().optional(), confirmed: z.boolean().optional(),
  }).strict().safeParse(input);
  if (!p.success) return BAD;
  return pasteCells(await requirePageActor(), p.data);
}

export async function duplicateItemAction(input: unknown): Promise<UiState<DuplicatedItem>> {
  const p = z.object({ recordId: ID, withUpdates: z.boolean().optional() }).strict().safeParse(input);
  if (!p.success) return BAD;
  return duplicateItem(await requirePageActor(), p.data);
}

export async function duplicateGroupAction(input: unknown): Promise<UiState<GroupDuplicate>> {
  const p = z.object({ board: BOARD, params: PARAMS, key: ID, confirmed: z.boolean().optional() }).strict().safeParse(input);
  if (!p.success) return BAD;
  return duplicateGroup(await requirePageActor(), p.data);
}

export async function duplicateBoardAction(input: unknown): Promise<UiState<BoardDuplicate>> {
  const p = z.object({ board: BOARD, name: z.string().trim().min(1).max(200), withItems: z.boolean(), confirmed: z.boolean().optional() }).strict().safeParse(input);
  if (!p.success) return BAD;
  return duplicateBoard(await requirePageActor(), p.data);
}

export async function moveTargetsAction(board: unknown): Promise<UiState<Array<{ key: string; name: string }>>> {
  const p = BOARD.safeParse(board);
  if (!p.success) return BAD;
  return moveTargets(await requirePageActor(), p.data);
}
