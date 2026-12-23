import { and, eq, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { studioDrafts, testimonials } from "@/lib/db/schema";
import { FORGET_WORDS } from "./words";

/**
 * A testimonial that may no longer be quoted leaves every ready draft that placed it: the words are gone from the
 * draft, not hidden. A used draft goes by its own thing's rules. Called in the withdrawal's own transaction, before
 * an erase's testimonials go.
 */
export async function forgetInDrafts(tx: Tx, testimonialId: string, why: "withdrawn" | "gone"): Promise<number> {
  const drafts = await tx
    .select()
    .from(studioDrafts)
    .where(and(eq(studioDrafts.state, "ready"), sql`${studioDrafts.testimonialIds} @> ARRAY[${testimonialId}]::text[]`))
    .for("update");
  if (!drafts.length) return 0;
  const [t] = await tx.select({ text: testimonials.text, shownAs: testimonials.shownAs, authorName: testimonials.authorName }).from(testimonials).where(eq(testimonials.id, testimonialId)).limit(1);
  const note = why === "withdrawn" ? FORGET_WORDS.withdrew(t?.shownAs || t?.authorName || "A customer") : FORGET_WORDS.gone;
  const outOfPost = (text: string) =>
    text
      .split(/\n{2,}/)
      .filter((p) => !(t?.text ? p.includes(`“${t.text}”`) : /^“/.test(p.trim())))
      .join("\n\n");
  const now = new Date();
  for (const d of drafts) {
    const notQuote = <B extends { type: string }>(b: B) => !(b.type === "quote" && (b as B & { testimonialId?: string }).testimonialId === testimonialId);
    await tx
      .update(studioDrafts)
      .set({
        ...(d.document ? { document: { ...d.document, blocks: d.document.blocks.filter(notQuote) } } : {}),
        ...(d.page ? { page: { ...d.page, document: { ...d.page.document, blocks: d.page.document.blocks.filter(notQuote) } } } : {}),
        ...(d.blogPost ? { blogPost: { ...d.blogPost, document: { ...d.blogPost.document, blocks: d.blogPost.document.blocks.filter(notQuote) } } } : {}),
        ...(d.post
          ? { post: { ...d.post, text: outOfPost(d.post.text), versions: Object.fromEntries(Object.entries(d.post.versions).map(([n, v]) => [n, outOfPost(v ?? "")])) } }
          : {}),
        testimonialIds: d.testimonialIds.filter((id) => id !== testimonialId),
        notes: d.notes.includes(note) ? d.notes : [...d.notes, note],
        updatedAt: now,
      })
      .where(eq(studioDrafts.id, d.id));
  }
  return drafts.length;
}
