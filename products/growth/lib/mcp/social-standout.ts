import { getDb } from "@/lib/db/client";
import { followUpOf } from "@/lib/social/follow-up";
import { postStandoutsOf, standoutLine } from "@/lib/social/standout";

/** Nothing where it has not done better. */
export async function standoutOut(postId: string) {
  const found = await postStandoutsOf(getDb(), postId);
  if (!found.length) return {};
  return {
    does_well: found.map((s) => ({ network: s.network, account_id: s.accountId, words: standoutLine(s), age: s.age, value: s.value, usual: s.usual, earlier_posts: s.earlier })),
    follow_up_post_id: await followUpOf(getDb(), postId),
  };
}
