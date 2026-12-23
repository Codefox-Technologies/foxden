import type { DbOrTx } from "@/lib/db/client";
import { leftOutWords, postDraft } from "./post-draft";

/** [] when it carries all of it or the post is gone. */
export async function postLeftOutKinds(dbx: DbOrTx, postId: string): Promise<string[]> {
  const { livePost } = await import("@/lib/blog/posts");
  const post = await livePost(dbx, postId);
  return post ? postDraft(post).leftOut : [];
}

/** The same in words: "Left out: 2 parts of the post the email cannot carry (...)", or null. */
export async function postLeftOut(dbx: DbOrTx, postId: string): Promise<string | null> {
  return leftOutWords(await postLeftOutKinds(dbx, postId));
}
