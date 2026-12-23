"use server";

import { z } from "zod/v3";
import { requirePageActor } from "@/lib/auth/page";
import { ENTITY_KEY_RE } from "@/lib/config/keys";
import { ACTIVITY_KINDS, boardActivity, type BoardActivityPage } from "@/lib/core/activity/board";
import { boardTrash, type TrashPage } from "@/lib/core/activity/trash";
import { purgeRecord, type PurgeResult } from "@/lib/core/records/purge";
import { withReadSnapshot } from "@/lib/db/tx";
import { runCommand, toUiError, type UiState } from "@/lib/ui/run";

const key = z.string().regex(ENTITY_KEY_RE);
const invalid = { error: "That request wasn't understood." };
const filters = z.object({
  board: key, person: z.string().uuid().optional(), field: key.optional(), kind: z.enum(ACTIVITY_KINDS).optional(),
  from: z.string().max(10).optional(), to: z.string().max(10).optional(), before: z.number().int().positive().optional(),
});

export async function boardActivityAction(input: unknown): Promise<UiState<BoardActivityPage>> {
  const actor = await requirePageActor();
  const p = filters.safeParse(input);
  if (!p.success) return invalid;
  try {
    return { ok: true, data: await withReadSnapshot((tx) => boardActivity(tx, actor, p.data)) };
  } catch (e) { return toUiError(e); }
}

export async function boardTrashAction(input: unknown): Promise<UiState<TrashPage>> {
  const actor = await requirePageActor();
  const p = z.object({ board: key, search: z.string().max(200), cursor: z.string().max(4000).nullable() }).safeParse(input);
  if (!p.success) return invalid;
  try {
    return { ok: true, data: await withReadSnapshot((tx) => boardTrash(tx, actor, p.data.board, p.data.search, p.data.cursor)) };
  } catch (e) { return toUiError(e); }
}

export async function purgeArchivedAction(input: unknown): Promise<UiState<PurgeResult>> {
  const actor = await requirePageActor();
  const p = z.object({ recordId: z.string().uuid(), confirmTitle: z.string().min(1).max(2000) }).safeParse(input);
  if (!p.success) return invalid;
  return runCommand(actor, (ctx) => purgeRecord(ctx, p.data));
}
