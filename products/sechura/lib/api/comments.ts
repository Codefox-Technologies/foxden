import { assertCanWrite, recordAccessView } from "@/lib/access/decision";
import { readableCard } from "@/lib/core/card/access";
import { commentOnRecord as postComment, type CommentView } from "@/lib/core/card/comments";
import type { CommandContext } from "@/lib/core/records/commands";
import type { Id } from "@/lib/core/types";

/**
 * Read and `comment` permission are checked FIRST, before the body is validated, so an empty or oversized
 * body can't tell a private record from a missing one. The command re-checks both under the row lock.
 */
export interface CommentInput { recordId: Id; body: string; visibility: "internal" | "client" }

export async function commentOnRecord(ctx: CommandContext, input: CommentInput): Promise<CommentView> {
  // The UNMASKED row: the decision reads participant fields a field rule may hide.
  const { scope, defs, rec } = await readableCard(ctx.tx, ctx.actor, input.recordId);
  const view = recordAccessView(defs, rec.row);
  assertCanWrite(scope, "comment", view, view);
  return postComment(ctx, input);
}
