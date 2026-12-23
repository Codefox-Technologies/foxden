import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { makeSmallCopies } from "@/lib/design/images";
import type { AreaJob } from "@/lib/jobs/area";
import { enqueueChainOnBoot, enqueueJob, enqueueNextRun } from "@/lib/jobs/service";
import { duePostsToTry, publishDue } from "./publish";

/** Started once: a later boot finds its key and adds nothing. */
export async function runSmallCopies(db: Db, payload: Record<string, unknown>): Promise<void> {
  const after = typeof payload.after === "string" ? payload.after : null;
  const last = await makeSmallCopies(db, after);
  if (last) await enqueueJob(db, "images.small_copies", { after: last }, { idempotencyKey: `images.small_copies:after:${last}` });
}

export const BLOG_TICK_MS = 60_000;

export async function enqueueBlogTickOnBoot(dbx: DbOrTx = getDb()): Promise<void> {
  await enqueueChainOnBoot(dbx, "blog.tick", "blog.tick:boot");
}

/**
 * The safety net under each scheduled version's own `blog.publish_due`. One key per post per minute, so a later tick
 * does not queue it again while it waits.
 */
export async function runBlogTick(db: Db, jobId: string, now: Date = new Date()): Promise<number> {
  await enqueueNextRun(db, "blog.tick", jobId, new Date(now.getTime() + BLOG_TICK_MS));
  const minute = new Date(Math.floor(now.getTime() / BLOG_TICK_MS) * BLOG_TICK_MS).toISOString();
  const due = await duePostsToTry(db, now);
  for (const d of due) await enqueueJob(db, "blog.publish_due", { versionId: d.versionId }, { idempotencyKey: `blog.publish_due:${d.postId}:tick:${minute}` });
  return due.length;
}

export const postJobs: readonly AreaJob[] = [
  {
    kind: "images.small_copies",
    run: (payload) => runSmallCopies(getDb(), payload),
    boot: async (db) => {
      await enqueueJob(db, "images.small_copies", {}, { idempotencyKey: "images.small_copies:once" });
    },
  },
  { kind: "blog.publish_due", run: async (payload) => void (await publishDue(getDb(), String(payload.versionId ?? ""))) },
  { kind: "blog.tick", run: async (_payload, job) => void (await runBlogTick(getDb(), job.id)), boot: (db) => enqueueBlogTickOnBoot(db) },
];
