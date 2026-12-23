"use server";

import { z } from "zod/v3";
import { sql } from "drizzle-orm";
import { ENTITY_KEY_RE } from "@/lib/config/keys";
import { requirePageActor } from "@/lib/auth/page";
import { rows, withReadSnapshot } from "@/lib/db/tx";
import { resolveBoard } from "@/lib/ui/board-data";
import { readProject, type BoardProject } from "@/lib/core/projects/projects";
import { NEVER_LIVE } from "@/lib/automations/view/visible";
import { toUiError, type UiState } from "@/lib/ui/run";
import type { Id } from "@/lib/core/types";

/** Names and states only. Read after the board paints, so the header's first paint carries no extra query. */
export interface BoardAutomation { key: string; name: string; state: "live" | "off" }

export async function boardAutomationsAction(board: string): Promise<UiState<{ items: BoardAutomation[]; typeKey: string }>> {
  const actor = await requirePageActor();
  const key = z.string().regex(ENTITY_KEY_RE).safeParse(board);
  if (!key.success) return { error: "That request wasn't understood." };
  try {
    return { ok: true, data: await withReadSnapshot(async (tx) => {
      const { board: b } = await resolveBoard(tx, actor, key.data);
      const found = await rows<{ key: string; name: string; off: boolean }>(tx, sql`
        SELECT DISTINCT a.key, a.name, ${NEVER_LIVE} AS off
        FROM automation a JOIN automation_grant g ON g.automation_id = a.id
        WHERE g.scope AND g.board_id = ${b.id}::uuid AND a.workspace_id = ${actor.principal.workspaceId} AND a.archived_at IS NULL
        ORDER BY a.name`);
      const type = await rows<{ key: string }>(tx, sql`SELECT key FROM object_type WHERE id = ${b.objectTypeId as Id}::uuid`);
      return { items: found.map((a) => ({ key: a.key, name: a.name, state: a.off ? "off" as const : "live" as const })), typeKey: type[0]?.key ?? "" };
    }) };
  } catch (e) {
    return toUiError(e);
  }
}

export async function boardProjectAction(board: string): Promise<UiState<BoardProject>> {
  const actor = await requirePageActor();
  const key = z.string().regex(ENTITY_KEY_RE).safeParse(board);
  if (!key.success) return { error: "That request wasn't understood." };
  try {
    return { ok: true, data: await withReadSnapshot(async (tx) => readProject(tx, actor, (await resolveBoard(tx, actor, key.data)).board)) };
  } catch (e) {
    return toUiError(e);
  }
}
