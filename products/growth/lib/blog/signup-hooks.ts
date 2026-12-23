import { and, eq, isNull, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { blogPosts, contacts, formSignups, postSignups } from "@/lib/db/schema";
import type { SignupHooks } from "@/lib/forms/hooks";
import { languagesNow } from "@/lib/languages/now";
import { postShowingForm } from "./showing";

/**
 * In the sign-up's own transaction. The post is checked again here: one that names a post not showing this form is
 * noted nowhere.
 */
export const blogSignupHooks: SignupHooks = {
  async recorded(tx, s) {
    if (s.page !== "post") return;
    const shown = await postShowingForm(tx, s.values.get("post"), s.form.id);
    if (!shown) return;
    await tx.insert(postSignups).values({ signupId: s.signupId, postId: shown.postId, createdAt: s.now }).onConflictDoNothing();
    await tx
      .update(formSignups)
      .set({ evidence: sql`${formSignups.evidence} || ${JSON.stringify({ post_id: shown.postId })}::jsonb` })
      .where(eq(formSignups.id, s.signupId));
    if (s.made) await languageFromPost(tx, s.contactId, shown.postId);
  },
  async confirmed(tx, s) {
    // An address already here takes the post's language only once its owner proved it, and only when they never said one.
    if (!s.proven || s.made) return;
    const [row] = await tx.select({ postId: postSignups.postId, contactId: formSignups.contactId }).from(postSignups).innerJoin(formSignups, eq(formSignups.id, postSignups.signupId)).where(eq(postSignups.signupId, s.signupId)).limit(1);
    if (row?.contactId) await languageFromPost(tx, row.contactId, row.postId);
  },
};

async function languageFromPost(tx: Tx, contactId: string, postId: string): Promise<void> {
  const [post] = await tx.select({ language: blogPosts.language, translationOf: blogPosts.translationOf }).from(blogPosts).where(eq(blogPosts.id, postId)).limit(1);
  if (!post) return;
  const grouped = post.translationOf !== null || (await tx.select({ id: blogPosts.id }).from(blogPosts).where(eq(blogPosts.translationOf, postId)).limit(1)).length > 0;
  if (!grouped && post.language === (await languagesNow(tx)).default) return;
  await tx.update(contacts).set({ language: post.language }).where(and(eq(contacts.id, contactId), isNull(contacts.language)));
}
