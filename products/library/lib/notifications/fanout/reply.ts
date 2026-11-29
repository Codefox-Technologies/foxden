/**
 * A reply in a thread, told to the people in it (design §9):
 * the delivery lane's `library.deliver.notice.reply` job
 * (lib/outbox/handlers/notices.ts) hands its payload here, and this tells each person it should through
 * `notify()` (lib/notifications/notify.ts), which keeps §7.5 and each person's choices.
 *
 * The people in a thread are whoever started it and whoever wrote in it before this reply. Its author is
 * never told of their own reply, and nobody the reply mentions hears of it twice: the mention is their
 * notice. A reply since deleted tells nobody.
 */
import { and, eq, isNull, lt, or } from "drizzle-orm";
import { commentFacts, commentNotice } from "@/lib/comments/notice";
import { commentMentions, comments, commentThreads } from "@/lib/db/schema";
import type { DeliveryContext } from "@/lib/outbox/jobs";
import { notify } from "../notify";

export async function fanOut(payload: Record<string, unknown>, ctx: DeliveryContext): Promise<void> {
  const facts = await commentFacts(ctx.db, String(payload.organisationId ?? ""), String(payload.commentId ?? ""));
  if (!facts) return;
  const [thread] = await ctx.db.select({ createdBy: commentThreads.createdBy }).from(commentThreads).where(eq(commentThreads.id, facts.threadId));
  const [self] = await ctx.db.select({ createdAt: comments.createdAt }).from(comments).where(eq(comments.id, facts.commentId));
  if (!thread || !self) return;
  const earlier = await ctx.db
    .selectDistinct({ authorId: comments.authorId })
    .from(comments)
    .where(and(eq(comments.threadId, facts.threadId), isNull(comments.deletedAt), or(lt(comments.createdAt, self.createdAt), and(eq(comments.createdAt, self.createdAt), lt(comments.id, facts.commentId)))));
  const mentioned = new Set(
    (await ctx.db.select({ userId: commentMentions.userId }).from(commentMentions).where(and(eq(commentMentions.commentId, facts.commentId), eq(commentMentions.outcome, "told")))).map((m) => m.userId),
  );
  const people = new Set([thread.createdBy, ...earlier.map((e) => e.authorId)]);
  people.delete(facts.authorId);
  for (const id of mentioned) people.delete(id);
  await notify(ctx.db, [...people].map((userId) => commentNotice(facts, userId, "comment.reply")));
}
