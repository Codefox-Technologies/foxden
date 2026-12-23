import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { notFound } from "@/lib/core/errors";
import { loadTypeDefs } from "@/lib/core/defs";
import type { Id } from "@/lib/core/types";
import { withReadSnapshot } from "@/lib/db/tx";
import { aiDestinationWords, aiMode } from "../mode";
import { admissionRefusal, loadAiSettings } from "../settings";
import { aiColumnBackfill, mayRunColumn, type BackfillInfo } from "./commands";
import { isAiColumn } from "./define";

/** Read through the person's own access: a board they can't read is not_found. */
export interface AiColumnContext {
  /** Null when AI would run; else the reason, in words. */
  blocked: string | null;
  /** Where a computation's data goes from this server now. */
  destination: string;
  isAdmin: boolean;
  fieldId: Id | null;
  /** Null for someone who may not run the column over its records (they see no counts either). */
  backfill: BackfillInfo | null;
}

export async function aiColumnContext(actor: Actor, input: { board: string; field?: string }): Promise<AiColumnContext> {
  const base = await withReadSnapshot(async (tx) => {
    const scope = await loadAccessScope(tx, actor);
    const board = [...scope.grants.keys()].map((id) => scope.boards.get(id)!).find((b) => b.key === input.board);
    if (!board) throw notFound("board");
    const defs = await loadTypeDefs(tx, board.objectTypeId);
    const field = input.field ? defs.fields.find((f) => f.key === input.field && !f.archivedAt) : undefined;
    if (input.field && (!field || !isAiColumn(field))) throw notFound("field");
    const mode = aiMode();
    const settings = await loadAiSettings(tx, actor.principal.workspaceId);
    return {
      blocked: admissionRefusal(settings, "column", mode)?.message ?? null,
      destination: aiDestinationWords(mode),
      isAdmin: actor.principal.role === "admin" && actor.principal.kind === "member",
      fieldId: field?.id ?? null,
      // The counts cover every board of the type: only for someone who may run it.
      mayRun: field ? await mayRunColumn(tx, actor, defs) : false,
    };
  });
  const { mayRun, ...rest } = base;
  return { ...rest, backfill: base.fieldId && mayRun ? await aiColumnBackfill(actor, base.fieldId) : null };
}
