import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { blogCategories, blogPosts, blogPostVersions } from "@/lib/db/schema";
import { getBlog } from "./blog";
import { blogIndexAddress, categoryAddress } from "./render";
import { sitemapAlternates } from "@/lib/languages/alternates";
import { languagesNow } from "@/lib/languages/now";

/**
 * Google reads `lastmod` only when it is right, and at most 50,000 addresses. `host` null: Growth's own address
 * (`/b/`).
 */
export async function blogSitemapUrls(dbx: DbOrTx, opts: { host: string | null }): Promise<Array<{ loc: string; lastmod: Date | null; alt?: string }>> {
  const b = await getBlog(dbx);
  if (!b || !b.look.index) return [];
  const prefix = opts.host ? `https://${opts.host}/` : `${env().BASE_URL.replace(/\/+$/, "")}/b/`;
  const posts = await dbx
    .select({ id: blogPosts.id, slug: blogPosts.slug, at: blogPosts.publishedAt, language: blogPosts.language, translationOf: blogPosts.translationOf, listed: sql<boolean>`coalesce((${blogPostVersions.document}->'settings'->>'index')::boolean, true)` })
    .from(blogPosts)
    .innerJoin(blogPostVersions, eq(blogPostVersions.id, blogPosts.liveVersionId))
    .where(and(isNull(blogPosts.archivedAt), isNotNull(blogPosts.liveVersionId)))
    .orderBy(desc(blogPosts.firstPublishedAt), desc(blogPosts.id))
    .limit(45_000);
  if (!posts.length) return [];
  const newest = posts.reduce<Date | null>((at, p) => (p.at && (!at || p.at > at) ? p.at : at), null);
  const categories = await dbx
    .select({
      slug: blogCategories.slug,
      at: sql<Date | null>`(SELECT max(p.published_at) FROM blog_posts p WHERE p.archived_at IS NULL AND p.live_version_id IS NOT NULL AND ${blogCategories.id} = ANY(p.live_category_ids))`.mapWith((v) => (v ? new Date(v as string) : null)),
    })
    .from(blogCategories)
    .where(and(isNull(blogCategories.archivedAt), sql`EXISTS (SELECT 1 FROM blog_posts p WHERE p.archived_at IS NULL AND p.live_version_id IS NOT NULL AND ${blogCategories.id} = ANY(p.live_category_ids))`))
    .orderBy(blogCategories.position);
  const listed = posts.filter((p) => p.listed).map((p) => ({ ...p, loc: `${prefix}${p.slug}` }));
  const alternates = sitemapAlternates(listed, (await languagesNow(dbx)).on);
  return [
    { loc: blogIndexAddress(prefix), lastmod: newest },
    ...listed.map((p) => ({ loc: p.loc, lastmod: p.at, ...(alternates.has(p.id) ? { alt: alternates.get(p.id)! } : {}) })),
    ...categories.map((c) => ({ loc: categoryAddress(prefix, c.slug), lastmod: c.at })),
  ];
}

const xml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

export const sitemapUrl = (u: { loc: string; lastmod: Date | null; alt?: string }): string => `<url><loc>${xml(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod.toISOString()}</lastmod>` : ""}${u.alt ?? ""}</url>`;

export const urlsetOpen = (urls: ReadonlyArray<{ alt?: string }>): string => `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${urls.some((u) => u.alt) ? ` xmlns:xhtml="http://www.w3.org/1999/xhtml"` : ""}>`;
