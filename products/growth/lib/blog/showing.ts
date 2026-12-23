import { and, desc, eq, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { blog, blogPosts, blogPostVersions, pageDomains } from "@/lib/db/schema";
import { growthHost } from "@/lib/pages/domains";
import type { PostDocument } from "./document";
import { postAddress } from "./posts";
import { END_FORM_BLOCK } from "./render";

/**
 * The post's own address and the block are all a sign-up's answer may lead back to; null, and the sign-up is one like
 * any other.
 */
export async function postShowingForm(dbx: DbOrTx, postId: unknown, formId: string): Promise<{ postId: string; address: string; blockId: string } | null> {
  if (typeof postId !== "string" || !/^bpo_[0-9A-Za-z]{16}$/.test(postId)) return null;
  const [row] = await dbx
    .select({ id: blogPosts.id, slug: blogPosts.slug, document: blogPostVersions.document })
    .from(blogPosts)
    .innerJoin(blogPostVersions, eq(blogPostVersions.id, blogPosts.liveVersionId))
    .where(and(eq(blogPosts.id, postId), isNull(blogPosts.archivedAt), isNotNull(blogPosts.liveVersionId)))
    .limit(1);
  if (!row) return null;
  const [b] = await dbx.select({ endFormId: blog.endFormId, host: pageDomains.host }).from(blog).leftJoin(pageDomains, and(eq(pageDomains.id, blog.domainId), isNull(pageDomains.removedAt))).where(eq(blog.id, "blog")).limit(1);
  const blocks = (row.document as PostDocument).blocks ?? [];
  const block = blocks.find((x) => x.type === "form" && x.formId === formId);
  const blockId = block ? block.id : b?.endFormId === formId ? END_FORM_BLOCK : null;
  if (!blockId) return null;
  return { postId: row.id, address: postAddress(row, b?.host ? { host: b.host } : null), blockId };
}

/** The post's own address and the block are all a request's answer may lead back to. */
export async function postShowingGuide(dbx: DbOrTx, postId: unknown, guideId: string): Promise<{ postId: string; address: string; host: string; blockId: string } | null> {
  if (typeof postId !== "string" || !/^bpo_[0-9A-Za-z]{16}$/.test(postId)) return null;
  const [row] = await dbx
    .select({ id: blogPosts.id, slug: blogPosts.slug, document: blogPostVersions.document })
    .from(blogPosts)
    .innerJoin(blogPostVersions, eq(blogPostVersions.id, blogPosts.liveVersionId))
    .where(and(eq(blogPosts.id, postId), isNull(blogPosts.archivedAt), isNotNull(blogPosts.liveVersionId)))
    .limit(1);
  if (!row) return null;
  const [b] = await dbx
    .select({ endFormId: blog.endFormId, endGuideId: blog.endGuideId, host: pageDomains.host })
    .from(blog)
    .leftJoin(pageDomains, and(eq(pageDomains.id, blog.domainId), isNull(pageDomains.removedAt)))
    .where(eq(blog.id, "blog"))
    .limit(1);
  const blocks = (row.document as PostDocument).blocks ?? [];
  const block = blocks.find((x) => x.type === "guide" && x.guideId === guideId);
  const blockId = block ? block.id : !b?.endFormId && b?.endGuideId === guideId ? END_FORM_BLOCK : null;
  if (!blockId) return null;
  return { postId: row.id, address: postAddress(row, b?.host ? { host: b.host } : null), host: b?.host ?? growthHost(), blockId };
}

export async function livePostAddress(dbx: DbOrTx, postId: string): Promise<string | null> {
  const [row] = await dbx
    .select({ id: blogPosts.id, slug: blogPosts.slug })
    .from(blogPosts)
    .where(and(eq(blogPosts.id, postId), isNull(blogPosts.archivedAt), isNotNull(blogPosts.liveVersionId)))
    .limit(1);
  if (!row) return null;
  const [b] = await dbx.select({ host: pageDomains.host }).from(blog).leftJoin(pageDomains, and(eq(pageDomains.id, blog.domainId), isNull(pageDomains.removedAt))).where(eq(blog.id, "blog")).limit(1);
  return postAddress(row, b?.host ? { host: b.host } : null);
}

export interface GuidePostShownOn {
  postId: string;
  headline: string;
  slug: string;
  live: boolean;
  draft: boolean;
}

const holds = (doc: SQL, guideId: string) => sql`coalesce((${doc})->'blocks', '[]'::jsonb) @> ${JSON.stringify([{ type: "guide", guideId }])}::jsonb`;

export async function postsShowingGuide(dbx: DbOrTx, guideId: string): Promise<{ posts: GuidePostShownOn[]; endOfEveryPost: boolean; host: string | null }> {
  const [rows, [b]] = await Promise.all([
    dbx
      .select({
        postId: blogPosts.id,
        headline: blogPosts.headline,
        slug: blogPosts.slug,
        live: sql<boolean>`${blogPostVersions.id} IS NOT NULL AND ${holds(sql`${blogPostVersions.document}`, guideId)}`,
        draft: sql<boolean>`${holds(sql`${blogPosts.draft}`, guideId)}`,
      })
      .from(blogPosts)
      .leftJoin(blogPostVersions, eq(blogPostVersions.id, blogPosts.liveVersionId))
      .where(and(isNull(blogPosts.archivedAt), or(holds(sql`${blogPosts.draft}`, guideId), and(isNotNull(blogPosts.liveVersionId), holds(sql`${blogPostVersions.document}`, guideId)))))
      .orderBy(desc(blogPosts.updatedAt), desc(blogPosts.id))
      .limit(200),
    dbx
      .select({ endFormId: blog.endFormId, endGuideId: blog.endGuideId, host: pageDomains.host })
      .from(blog)
      .leftJoin(pageDomains, and(eq(pageDomains.id, blog.domainId), isNull(pageDomains.removedAt)))
      .where(eq(blog.id, "blog"))
      .limit(1),
  ]);
  return { posts: rows.map((r) => ({ ...r, live: Boolean(r.live), draft: Boolean(r.draft) })), endOfEveryPost: Boolean(b && !b.endFormId && b.endGuideId === guideId), host: b?.host ?? null };
}

export async function postShownCounts(dbx: DbOrTx, ids: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>(ids.map((id) => [id, 0]));
  if (ids.length === 0) return out;
  const rows = (await dbx.execute(sql`
    SELECT g.guide_id, count(DISTINCT p.id)::int AS posts
    FROM blog_posts p
    LEFT JOIN blog_post_versions v ON v.id = p.live_version_id
    CROSS JOIN LATERAL (
      SELECT b->>'guideId' AS guide_id FROM jsonb_array_elements(coalesce(p.draft->'blocks', '[]'::jsonb)) b WHERE b->>'type' = 'guide'
      UNION
      SELECT b->>'guideId' FROM jsonb_array_elements(coalesce(v.document->'blocks', '[]'::jsonb)) b WHERE b->>'type' = 'guide'
    ) g
    WHERE p.archived_at IS NULL AND g.guide_id IN ${[...ids]}
    GROUP BY g.guide_id`)) as unknown as Array<{ guide_id: string; posts: number }>;
  for (const r of rows) out.set(r.guide_id, r.posts);
  const [b] = await dbx.select({ endFormId: blog.endFormId, endGuideId: blog.endGuideId }).from(blog).where(eq(blog.id, "blog")).limit(1);
  if (b && !b.endFormId && b.endGuideId && out.has(b.endGuideId)) out.set(b.endGuideId, out.get(b.endGuideId)! + 1);
  return out;
}
