/**
 * The people are those the mentions were resolved to as the comment was written (`comment_mentions`,
 * outcome `told`). Each is told once per comment, however often the job runs or the comment is edited; a
 * comment since deleted tells nobody.
 */
import { and, eq } from "drizzle-orm";
import { commentFacts, commentNotice } from "@/lib/comments/notice";
import { commentMentions } from "@/lib/db/schema";
import type { DeliveryContext } from "@/lib/outbox/jobs";
import { notify } from "../notify";

export async function fanOut(payload: Record<string, unknown>, ctx: DeliveryContext): Promise<void> {
  const facts = await commentFacts(ctx.db, String(payload.organisationId ?? ""), String(payload.commentId ?? ""));
  if (!facts) return;
  const told = await ctx.db
    .select({ userId: commentMentions.userId })
    .from(commentMentions)
    .where(and(eq(commentMentions.commentId, facts.commentId), eq(commentMentions.outcome, "told")));
  await notify(ctx.db, told.map((m) => commentNotice(facts, m.userId, "comment.mention")));
}
