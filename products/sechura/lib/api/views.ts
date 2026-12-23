import { z } from "zod/v4";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { loadTypeDefs } from "@/lib/core/defs";
import { compileContextFor } from "@/lib/core/query/list";
import { listViews } from "@/lib/core/views/commands";
import { viewForReader, viewReadsHidden } from "@/lib/ui/field-rules";
import { ApiError } from "./errors";
import { issuesText } from "./schemas";
import { apiRead } from "./operations";

/**
 * Shared views plus the credential's person's OWN; nobody else's personal view is ever listed. A view
 * whose records or layout depend on a field hidden from the caller isn't listed, and a hidden column of
 * one that is listed is left out.
 */
export const ListViewsInput = z.object({ board: z.string().min(1).max(100).describe("Board key.") }).strict();

export async function listViewsOp(actor: Actor, raw: unknown) {
  const r = ListViewsInput.safeParse(raw ?? {});
  if (!r.success) throw new ApiError(422, "validation", issuesText(r.error));
  return apiRead(async (tx) => {
    const saved = await listViews(tx, actor, r.data.board);
    const scope = await loadAccessScope(tx, actor);
    const board = saved[0] && scope.boards.get(saved[0].boardId);
    let views = saved;
    if (board) {
      const defs = await loadTypeDefs(tx, board.objectTypeId);
      const { lookup } = await compileContextFor(tx, scope, defs);
      views = saved.filter((v) => !viewReadsHidden(scope, defs, lookup, v.definition)).map((v) => viewForReader(scope, defs, lookup, v));
    }
    return {
      board: r.data.board,
      views: views.map((v) => ({
        key: v.key, name: v.name, kind: v.kind, scope: v.personal ? "personal" : "shared", locked: v.locked,
        // Stored form: stage and choice references are ids.
        definition: v.definition,
      })),
    };
  });
}
