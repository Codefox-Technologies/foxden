import { eq } from "drizzle-orm";
import { blogSite, postContextFor } from "@/lib/blog/context";
import { renderPost } from "@/lib/blog/render";
import type { Db } from "@/lib/db/client";
import { blogPosts, campaigns, pages, type TranslatedFrom } from "@/lib/db/schema";
import { renderDocument } from "@/lib/design/render";
import { pageContextFor, pageSite } from "@/lib/pages/context";
import { renderPage } from "@/lib/pages/render";

/** As it stands now, which is what a person checks the words against. Null when it is gone. */
export async function translationSource(db: Db, from: TranslatedFrom, look: Parameters<typeof renderDocument>[1]): Promise<{ html: string; name: string; visitor: boolean } | null> {
  if (from.kind === "campaign") {
    const [c] = await db.select({ name: campaigns.name, subject: campaigns.subject, document: campaigns.document }).from(campaigns).where(eq(campaigns.id, from.id)).limit(1);
    return c ? { html: renderDocument(c.document, c.subject ? { ...look, subject: c.subject } : look).html, name: c.name, visitor: false } : null;
  }
  if (from.kind === "page") {
    const [p] = await db.select().from(pages).where(eq(pages.id, from.id)).limit(1);
    const site = p ? await pageSite(db) : null;
    if (!p || !site) return null;
    const ctx = await pageContextFor(db, site, { id: p.id, name: p.name, slug: p.slug, isHome: p.isHome }, null, p.draft);
    return { html: renderPage(p.draft, ctx, { preview: true, noScript: true }).html, name: p.name, visitor: true };
  }
  const [post] = await db.select().from(blogPosts).where(eq(blogPosts.id, from.id)).limit(1);
  const blog = post ? await blogSite(db) : null;
  if (!post || !blog) return null;
  const ctx = await postContextFor(db, blog, { slug: post.slug, headline: post.draft.head.headline }, post.draft);
  return { html: renderPost(post.draft, ctx, { preview: true, noScript: true, endFormId: blog.blog.endFormId, endGuideId: blog.blog.endGuideId }).html, name: post.draft.head.headline || post.slug, visitor: true };
}
