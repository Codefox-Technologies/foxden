import { enqueueChainOnBoot, enqueueJob, enqueueNextRun } from "@/lib/jobs/service";
import type { Db, DbOrTx } from "@/lib/db/client";
import { getDb } from "@/lib/db/client";
import { duePosts } from "./publish";

/**
 * The safety net under every post's own publish job (a target whose lease ran out: a worker died between the send and
 * the record). One key per post per minute, so it runs once.
 */
export const SOCIAL_TICK_MS = 60_000;

export async function enqueueSocialTickOnBoot(dbx: DbOrTx = getDb()): Promise<void> {
  await enqueueChainOnBoot(dbx, "social.tick", "social.tick:boot");
}

export async function runSocialTick(db: Db, jobId: string, now: Date = new Date()): Promise<{ posts: number; figures: number }> {
  await enqueueNextRun(db, "social.tick", jobId, new Date(now.getTime() + SOCIAL_TICK_MS));
  const minute = new Date(Math.floor(now.getTime() / SOCIAL_TICK_MS) * SOCIAL_TICK_MS).toISOString();
  const due = await duePosts(db, now);
  for (const id of due) await enqueueJob(db, "post.publish", { postId: id }, { idempotencyKey: `post.publish:${id}:tick:${minute}` });
  const { dueComments, commentJobKey } = await import("./first-comment");
  for (const c of await dueComments(db, now)) await enqueueJob(db, "post.comment", c, { idempotencyKey: `${commentJobKey(c.postId, c.accountId, "tick")}:${minute}` });
  const { queueDueFeedReads } = await import("./feed-drafts");
  await queueDueFeedReads(db, now);
  const { queueDueFigures } = await import("./figures");
  const figures = await queueDueFigures(db, now);
  return { posts: due.length, figures };
}
