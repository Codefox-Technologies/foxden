import { and, inArray, isNotNull, isNull, or, sql, type AnyColumn } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { blogPosts, blogPostVersions } from "@/lib/db/schema";
import type { CalendarFace } from "@/lib/social/calendar-faces";
import type { PostDocument } from "./document";

/** Of the version the calendar places it by, so the drawer shows what will go. */
export async function blogPostFaces(dbx: DbOrTx, ids: readonly string[]): Promise<Record<string, CalendarFace>> {
  if (!ids.length) return {};
  // Only the head of each document, and only the versions the calendar may place a post by, never every version at up
  // to 300 KB each.
  const head = (doc: AnyColumn) => sql<PostDocument["head"]>`${doc}->'head'`;
  const posts = await dbx.select({ id: blogPosts.id, head: head(blogPosts.draft), live: blogPosts.liveVersionId, scheduled: blogPosts.scheduledVersionId }).from(blogPosts).where(inArray(blogPosts.id, [...ids]));
  const placed = posts.flatMap((p) => [p.live, p.scheduled].filter((x): x is string => x !== null));
  const versions = await dbx
    .select({ id: blogPostVersions.id, postId: blogPostVersions.postId, head: head(blogPostVersions.document), asked: blogPostVersions.askedAt, answered: blogPostVersions.answeredAt })
    .from(blogPostVersions)
    .where(and(inArray(blogPostVersions.postId, [...ids]), or(placed.length ? inArray(blogPostVersions.id, placed) : undefined, and(isNotNull(blogPostVersions.askedAt), isNull(blogPostVersions.answeredAt)))));
  const out: Record<string, CalendarFace> = {};
  for (const p of posts) {
    const own = versions.filter((v) => v.postId === p.id);
    const h = (own.find((v) => v.asked && !v.answered) ?? own.find((v) => v.id === p.scheduled) ?? own.find((v) => v.id === p.live))?.head ?? p.head;
    out[`blog_post:${p.id}`] = { picture: h?.cover?.src || null, line: h?.standfirst || null, subject: null, post: null, series: null };
  }
  return out;
}
