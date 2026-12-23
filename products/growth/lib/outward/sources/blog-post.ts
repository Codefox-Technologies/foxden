import { and, eq, gte, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { blogAddress, changeCategory } from "@/lib/blog/blog";
import { changeFields, waitingBlogChange } from "@/lib/blog/held-changes";
import { listBlogPosts, postView, type PostView } from "@/lib/blog/posts";
import { BLOG_PART_WORDS, CATEGORY_PART_WORDS, POST_STATE_COPY, UNTITLED_POST } from "@/lib/blog/words";
import type { DbOrTx } from "@/lib/db/client";
import { blog, blogPosts, pageDomains } from "@/lib/db/schema";
import type { CalendarItem, OutwardSource, WaitingItem } from "../types";
import { waitingWords } from "../words";

/**
 * The ask on the blog's public parts has the id `settings`. An agent never decides. A post is on the calendar at most
 * once in a period: a waiting ask at the time it asks for, else a schedule, else the day it first went live.
 */

const where = (address: string) => address.replace(/^https?:\/\//, "");

/** The post on the calendar between `from` and `to`, as this viewer sees it, or null when none of its times falls there. */
export function postCalendarItem(v: PostView, viewer: User, from: Date, to: Date, now: Date = new Date()): CalendarItem | null {
  const inside = (at: Date | null | undefined): at is Date => !!at && at.getTime() >= from.getTime() && at.getTime() < to.getTime();
  const title = v.post.headline || UNTITLED_POST;
  const base = { kind: "blog_post" as const, id: v.post.id, title, href: `/blog/${v.post.id}`, where: `Blog, ${where(v.address)}`, networks: [] };
  const askedAt = v.ask ? (v.ask.askedFor ?? v.ask.askedAt) : null;
  if (v.ask && inside(askedAt)) {
    const decide = viewer.kind !== "agent";
    return { ...base, at: askedAt, state: "waiting", words: waitingWords(decide), tone: "warning", movable: false };
  }
  if (v.scheduled && inside(v.scheduled.at)) {
    const fingerprint = `${v.scheduled.id}@${v.scheduled.at.toISOString()}`;
    return { ...base, at: v.scheduled.at, state: "scheduled", words: POST_STATE_COPY.scheduled.label, tone: "info", movable: v.scheduled.at.getTime() > now.getTime(), fingerprint };
  }
  if (v.live && inside(v.post.firstPublishedAt)) {
    return { ...base, at: v.post.firstPublishedAt, state: "published", words: v.changedSinceLive ? POST_STATE_COPY.changed.label : POST_STATE_COPY.live.label, tone: "success", movable: false };
  }
  return null;
}

async function itemNow(dbx: DbOrTx, id: string, viewer: User): Promise<CalendarItem | null> {
  const v = await postView(dbx, id);
  if (!v) return null;
  return postCalendarItem(v, viewer, new Date(0), new Date(8.64e15));
}

export const blogPostSource: OutwardSource = {
  kind: "blog_post",
  async waiting(dbx, viewer) {
    const out: WaitingItem[] = [];
    const held = await waitingBlogChange(dbx);
    const [b] = await dbx.select({ host: pageDomains.host }).from(blog).leftJoin(pageDomains, eq(pageDomains.id, blog.domainId)).limit(1);
    if (held) {
      const { change, askedByName, askedByAgent } = held;
      const c = change.change;
      const category = await changeCategory(dbx, c);
      const fields = changeFields(c);
      const words = "category" in c ? CATEGORY_PART_WORDS : BLOG_PART_WORDS;
      const address = "fields" in c && c.fields && "domainId" in c.fields;
      out.push({
        kind: "blog_post",
        id: "settings",
        title: category ? `Blog category: ${category.name}` : "Blog settings",
        detail: ("archive" in c && c.archive) || ("restore" in c && c.restore) ? null : [...new Set(fields.map((f) => words[f] ?? f))].join(", "),
        href: "/blog/settings",
        asks: "archive" in c && c.archive ? "Archive a category its live posts name" : "restore" in c && c.restore ? "Bring back a category its live posts name" : "Change what the blog's readers see",
        askedBy: change.askedBy ? { id: change.askedBy, name: askedByName ?? "An agent", agent: askedByAgent } : null,
        askedAt: change.askedAt,
        askedFor: null,
        note: change.askNote,
        where: blogAddress(b?.host ? { host: b.host } : null),
        decide: viewer.kind !== "agent" && (!address || canManage(viewer)),
      });
    }
    const asked = (await listBlogPosts(dbx, { state: "waiting", limit: 200 })).filter((v) => v.ask);
    asked.sort((a, z) => a.ask!.askedAt.getTime() - z.ask!.askedAt.getTime() || (a.post.id < z.post.id ? -1 : 1));
    for (const v of asked) {
      const ask = v.ask!;
      out.push({
        kind: "blog_post",
        id: v.post.id,
        title: v.post.headline || UNTITLED_POST,
        detail: v.live ? `Live now: version ${v.live.number}` : v.scheduled ? `Scheduled now: version ${v.scheduled.number}` : "Not live yet",
        href: `/blog/${v.post.id}`,
        asks: `Publish version ${ask.number}`,
        askedBy: ask.askedBy ? { id: ask.askedBy, name: ask.askedByName ?? "An agent", agent: ask.askedByAgent } : null,
        askedAt: ask.askedAt,
        askedFor: ask.askedFor,
        note: ask.note,
        where: where(v.address),
        decide: viewer.kind !== "agent",
      });
    }
    return out;
  },

  async between(dbx, from, to, viewer) {
    const span = (col: typeof blogPosts.scheduledFor | typeof blogPosts.firstPublishedAt) => and(gte(col, from), lt(col, to));
    const asks = sql`EXISTS (SELECT 1 FROM blog_post_versions w WHERE w.post_id = ${blogPosts.id} AND w.asked_at IS NOT NULL AND w.answered_at IS NULL AND coalesce(w.asked_for, w.asked_at) >= ${from.toISOString()}::timestamptz AND coalesce(w.asked_for, w.asked_at) < ${to.toISOString()}::timestamptz)`;
    const ids = await dbx
      .select({ id: blogPosts.id })
      .from(blogPosts)
      .where(and(isNull(blogPosts.archivedAt), or(asks, and(isNotNull(blogPosts.scheduledVersionId), span(blogPosts.scheduledFor)), and(isNotNull(blogPosts.liveVersionId), span(blogPosts.firstPublishedAt)))))
      .limit(500);
    if (!ids.length) return [];
    const now = new Date();
    const items: CalendarItem[] = [];
    for (const { id } of ids) {
      const v = await postView(dbx, id);
      const item = v ? postCalendarItem(v, viewer, from, to, now) : null;
      if (item) items.push(item);
    }
    return items;
  },

  async move(db, by, id, to, via) {
    const { moveScheduledPost } = await import("@/lib/blog/publish");
    const done = await moveScheduledPost(db, by, id, { at: to.at, fingerprint: to.fingerprint, zone: to.zone }, via);
    if ("error" in done) return done;
    const item = await itemNow(db, id, by);
    if (!item) return { error: "This cannot be moved." };
    return { item, said: done.outcome === "asked" ? "It waits for a person to publish it at that time; the post stays scheduled as it was until then." : null };
  },
};
