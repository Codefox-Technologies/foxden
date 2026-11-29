/**
 * A mention in a comment, told to the person mentioned (design §9):
 * the delivery lane's `library.deliver.notice.mention` job
 * (lib/outbox/handlers/notices.ts) hands its payload here, and this tells each person it should through
 * `notify()` (lib/notifications/notify.ts), which keeps §7.5 and each person's choices.
 *
 * The payload names the comment (`{ organisationId, commentId }`); the people are those its mentions were
 * resolved to as it was written (`comment_mentions`, outcome `told`: people who could read the page, never
 * its author or an agent). Each is told once per comment (the notice's key), however often the job runs or
 * the comment is edited; a comment since deleted tells nobody.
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
