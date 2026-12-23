import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { blogPosts, blogPostVersions } from "@/lib/db/schema";
import { endonymOf, languageLabel } from "@/lib/languages/codes";
import { holdLanguage, languagesNow } from "@/lib/languages/now";
import { translationDraftFor, useTranslationDraft } from "@/lib/studio/translate";
import { checkPost, type PostDocument } from "./document";
import { createBlogPost, type PostRow } from "./posts";
import { POST_REFUSE } from "./words";

/**
 * One per language in a group, never a translation's translation. The blog's categories are one set for every
 * language.
 */

export const POST_TRANSLATION_REFUSE = {
  ofTranslation: "This post is a translation itself. Translate the post it was made from.",
  same: (code: string) => `This post is written in ${languageLabel(code)} already. Choose another language.`,
  notOn: (code: string) => `${languageLabel(code)} is not turned on. Turn it on on Settings, Writing (set_languages) first.`,
  exists: (code: string, id: string) => `This post has a ${languageLabel(code).replace(/ \(.*\)$/, "")} translation already (${id}). Open it and change it there.`,
  from: 'from is "copy" (the post\'s draft, to translate by hand) or the draft_id draft_translation answered.',
} as const;

export interface GroupPost {
  id: string;
  headline: string;
  language: string;
  slug: string;
  live: boolean;
  publishedAt: Date | null;
  isBase: boolean;
  /** The base went live again after it was last published (or made): a finding, never a gate. */
  stale: boolean;
}

type Row = Pick<PostRow, "id" | "headline" | "slug" | "language" | "translationOf" | "liveVersionId" | "publishedAt" | "createdAt">;

async function groupRows(dbx: DbOrTx, post: Pick<PostRow, "id" | "translationOf">): Promise<Row[]> {
  const base = post.translationOf ?? post.id;
  return dbx
    .select({ id: blogPosts.id, headline: blogPosts.headline, slug: blogPosts.slug, language: blogPosts.language, translationOf: blogPosts.translationOf, liveVersionId: blogPosts.liveVersionId, publishedAt: blogPosts.publishedAt, createdAt: blogPosts.createdAt })
    .from(blogPosts)
    .where(and(or(eq(blogPosts.id, base), eq(blogPosts.translationOf, base)), isNull(blogPosts.archivedAt)))
    .orderBy(sql`${blogPosts.translationOf} IS NOT NULL`, asc(blogPosts.language));
}

export async function postGroup(dbx: DbOrTx, post: Pick<PostRow, "id" | "translationOf">): Promise<GroupPost[]> {
  const rows = await groupRows(dbx, post);
  if (rows.length <= 1) return [];
  const base = rows.find((r) => r.translationOf === null);
  const [baseLive] = base?.liveVersionId ? await dbx.select({ madeAt: blogPostVersions.madeAt }).from(blogPostVersions).where(eq(blogPostVersions.id, base.liveVersionId)).limit(1) : [];
  return rows.map((r) => ({
    id: r.id,
    headline: r.headline,
    language: r.language,
    slug: r.slug,
    live: r.liveVersionId !== null,
    publishedAt: r.publishedAt,
    isBase: r.translationOf === null,
    stale: r.translationOf !== null && baseLive !== undefined && baseLive.madeAt.getTime() > (r.publishedAt ?? r.createdAt).getTime(),
  }));
}

/** Only in languages the company has on. */
export async function liveLanguagesOfPost(dbx: DbOrTx, post: Pick<PostRow, "id" | "translationOf">, prefix: string): Promise<Array<{ code: string; name: string; href: string; current: boolean; base: boolean }>> {
  const on = (await languagesNow(dbx)).on;
  const rows = (await groupRows(dbx, post)).filter((r) => r.liveVersionId !== null && on.includes(r.language));
  if (rows.length < 2) return [];
  return rows.map((r) => ({ code: r.language, name: endonymOf(r.language), href: `${prefix}${r.slug}`, current: r.id === post.id, base: r.translationOf === null }));
}

export interface CreatePostTranslationInput {
  postId: unknown;
  language: unknown;
  from?: unknown;
  slug?: unknown;
}

export async function createPostTranslation(db: Db, by: User, input: CreatePostTranslationInput): Promise<Refused | PostRow> {
  const id = typeof input.postId === "string" ? input.postId : "";
  const [base] = await db.select().from(blogPosts).where(eq(blogPosts.id, id)).limit(1);
  if (!base || base.archivedAt) return { error: POST_REFUSE.notFound(id) };
  if (base.translationOf) return { error: POST_TRANSLATION_REFUSE.ofTranslation };
  const code = typeof input.language === "string" ? input.language.trim().toLowerCase() : "";
  const languages = await languagesNow(db);
  if (!languages.on.includes(code)) return { error: POST_TRANSLATION_REFUSE.notOn(code || String(input.language ?? "")) };
  if (code === base.language) return { error: POST_TRANSLATION_REFUSE.same(code) };
  const [have] = await db.select({ id: blogPosts.id }).from(blogPosts).where(and(eq(blogPosts.translationOf, base.id), eq(blogPosts.language, code))).limit(1);
  if (have) return { error: POST_TRANSLATION_REFUSE.exists(code, have.id) };
  const from = input.from === undefined || input.from === null || input.from === "" ? "copy" : input.from;
  if (typeof from !== "string") return { error: POST_TRANSLATION_REFUSE.from };
  return db.transaction(async (tx) => {
    // The language held on while its translation is made: turned off meanwhile, it is refused.
    if (!(await holdLanguage(tx, code))) return { error: POST_TRANSLATION_REFUSE.notOn(code) };
    let doc: PostDocument = base.draft;
    let draft = null;
    if (from !== "copy") {
      const found = await translationDraftFor(tx, by, from, "blog_post", base.id, code);
      if ("error" in found) return found;
      const read = checkPost(found.document).document;
      if (!read) return { error: POST_TRANSLATION_REFUSE.from };
      doc = read;
      draft = found.draft;
    }
    const slug = typeof input.slug === "string" && input.slug.trim() ? input.slug : `${base.slug}-${code}`.slice(0, 60);
    const studio = draft ? { from: { kind: "studio" as const, draftId: draft.id } } : {};
    const inTx = tx as unknown as Db;
    let made = await createBlogPost(inTx, by, { document: doc, slug, ...studio });
    if ("error" in made && typeof input.slug !== "string") made = await createBlogPost(inTx, by, { document: doc, ...studio });
    if ("error" in made) return made;
    const [row] = await tx.update(blogPosts).set({ language: code, translationOf: base.id }).where(eq(blogPosts.id, made.id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "blog_post.translation_made", targetType: "blog_post", targetId: made.id, meta: { language: code, from: draft ? "studio" : "copy", base: base.id } });
    if (draft) await useTranslationDraft(tx, by, draft, { kind: "blog_post", id: made.id });
    return row!;
  });
}
