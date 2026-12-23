import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { isRefused, type Refused } from "@/lib/access/manage";
import { aiReady } from "@/lib/ai/client";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { posts, socialAccounts } from "@/lib/db/schema";
import type { CoreOptions } from "@/lib/studio/core";
import { createPostDraft } from "@/lib/studio/post-drafts";
import { useDraft } from "@/lib/studio/use";
import { createPost, getPost } from "./posts";
import { postStandoutsOf } from "./standout";
import { POST_LIMITS, STANDOUT_REFUSE } from "./words";

/** Only a person's press makes it: there is no tool. */

const BRIEF =
  "Write a follow-up to the earlier post given as the source, which did much better than our usual. Build on its subject with one new, concrete point. Do not repeat its words and do not quote its figures.";

export async function followUpOf(dbx: DbOrTx, postId: string): Promise<string | null> {
  const [row] = await dbx
    .select({ id: posts.id })
    .from(posts)
    .where(sql`${posts.madeFrom}->>'kind' = 'follow_up' AND ${posts.madeFrom}->>'key' = ${postId}`)
    .limit(1);
  return row?.id ?? null;
}

export async function draftFollowUp(db: Db, by: User, postId: string, opts: CoreOptions): Promise<Refused | { id: string }> {
  if (by.kind === "agent") return { error: STANDOUT_REFUSE.person };
  const post = await getPost(db, by, postId);
  if (!post) return { error: STANDOUT_REFUSE.notFound };
  if (post.ownerId && post.ownerId !== by.id) return { error: STANDOUT_REFUSE.notYours };
  const had = await followUpOf(db, postId);
  if (had) return { id: had };
  const standouts = await postStandoutsOf(db, postId);
  if (!standouts.length) return { error: STANDOUT_REFUSE.none };
  const asked = post.accounts.map((x) => x.id);
  const live = asked.length
    ? new Set((await db.select({ id: socialAccounts.id }).from(socialAccounts).where(and(inArray(socialAccounts.id, asked), ne(socialAccounts.state, "disconnected")))).map((x) => x.id))
    : new Set<string>();
  const accountIds = asked.filter((id) => live.has(id));
  const madeFrom = { kind: "follow_up" as const, post: postId, key: postId };
  const name = `Follow-up: ${post.name}`.slice(0, POST_LIMITS.name);
  const url = post.targets.find((t) => t.accountId === standouts[0]!.accountId)?.remoteUrl ?? post.link?.url ?? null;

  try {
    if (accountIds.length && (await aiReady("best", opts))) {
      const draft = await createPostDraft(db, by, { brief: BRIEF, sourceId: `growth:post/${postId}`, accountIds, name }, opts);
      if ("error" in draft) return { error: draft.error };
      return await db.transaction(async (tx) => {
        const used = await useDraft(tx as unknown as Db, by, draft.id, { as: "post" });
        if (isRefused(used)) return used;
        await tx.update(posts).set({ madeFrom }).where(eq(posts.id, used.target.id));
        return { id: used.target.id };
      });
    }
    // The link is never fetched: a draft made by a press reads nothing from the network.
    const made = await createPost(db, by, {
      whose: post.ownerId ? "me" : "company",
      name,
      text: "",
      accountIds,
      madeFrom,
      ...(url ? { link_kept: { url, title: post.name, description: "", card_image: null, fetched_at: null, fetch: "ok" as const } } : {}),
    });
    return "error" in made ? made : { id: made.id };
  } catch (err) {
    // Pressed twice at once: the one that was made first.
    const first = isUniqueViolation(err) ? await followUpOf(db, postId) : null;
    if (first) return { id: first };
    throw err;
  }
}
