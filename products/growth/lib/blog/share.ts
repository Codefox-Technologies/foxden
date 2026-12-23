import { desc, eq, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { blogPostVersions, images, posts as socialPosts } from "@/lib/db/schema";
import { OWN_IMAGE } from "@/lib/design/document";
import { listAccounts } from "@/lib/social/accounts";
import { createPostWithOwnCard, type PostRow as SocialPostRow } from "@/lib/social/posts";
import { POST_LIMITS as SOCIAL_LIMITS, POST_STATE_COPY as SOCIAL_STATE_COPY } from "@/lib/social/words";
import type { PostDocument } from "./document";
import { postView } from "./posts";
import { POST_REFUSE, SHARE_REFUSE } from "./words";

/**
 * The card's picture is copied from the image library, never read over the network, which a box behind a private
 * address would refuse. Nothing is scheduled or sent.
 */

const HOUR = 3_600_000;

/** The live version, else the scheduled one. */
async function shownDocument(db: Db, view: NonNullable<Awaited<ReturnType<typeof postView>>>): Promise<PostDocument> {
  if (view.live) return view.live.document;
  const [row] = await db.select({ document: blogPostVersions.document }).from(blogPostVersions).where(eq(blogPostVersions.id, view.scheduled!.id)).limit(1);
  return row!.document;
}

/** Null when it is not the library's. */
export async function libraryObject(db: DbOrTx, src: string): Promise<string | null> {
  if (!OWN_IMAGE.test(src)) return null;
  const name = src.slice("/api/public/images/".length);
  const [row] = await db.select({ name: images.name }).from(images).where(eq(images.name, name)).limit(1);
  return row ? `images/${row.name}` : null;
}

function nameOf(headline: string): string {
  if (headline.length <= SOCIAL_LIMITS.name) return headline;
  const cut = headline.slice(0, SOCIAL_LIMITS.name - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 60)).trim()}…`;
}

export async function shareBlogPost(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | SocialPostRow> {
  const view = await postView(db, id);
  if (!view) return { error: POST_REFUSE.notFound(id) };
  if (view.post.archivedAt || (!view.live && !view.scheduled)) return { error: SHARE_REFUSE.notOut };
  const doc = await shownDocument(db, view);
  const { head, settings } = doc;
  const company = await listAccounts(db, by, { whose: "company" });
  const publishAt = view.live ? new Date(Math.ceil((now.getTime() + 1) / HOUR) * HOUR) : new Date(view.scheduled!.at.getTime() + HOUR);
  const description = settings.description || head.standfirst;
  return db.transaction(async (tx) => {
    const made = await createPostWithOwnCard(
      tx,
      by,
      {
        name: nameOf(head.headline),
        // Not typed by a person, so never one the search reads.
        nameMade: true,
        text: description,
        link: { url: view.address, title: settings.title || head.headline, description, imageObjectKey: await libraryObject(tx, settings.image || head.cover.src) },
        publishAt,
        accountIds: company.length === 1 ? [company[0]!.id] : [],
        from: "blog_post",
      },
      now,
    );
    if ("error" in made) return made;
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "blog_post.shared", targetType: "blog_post", targetId: id, meta: { post_id: made.id } });
    return made;
  });
}

/** A second press is then a choice. */
export async function socialPostsLinking(dbx: DbOrTx, address: string): Promise<Array<{ id: string; name: string; state: string; at: string | null }>> {
  const rows = await dbx
    .select({ id: socialPosts.id, name: socialPosts.name, state: socialPosts.state, at: socialPosts.publishAt })
    .from(socialPosts)
    .where(sql`${socialPosts.link}->>'url' = ${address}`)
    .orderBy(desc(socialPosts.createdAt), desc(socialPosts.id))
    .limit(3);
  return rows.map((r) => ({ id: r.id, name: r.name, state: SOCIAL_STATE_COPY[r.state as keyof typeof SOCIAL_STATE_COPY]?.label ?? r.state, at: r.at?.toISOString() ?? null }));
}
