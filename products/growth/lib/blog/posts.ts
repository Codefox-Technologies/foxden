import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { and, count, desc, eq, inArray, isNotNull, isNull, ne, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { env } from "@/lib/config/env";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { blog, blogCategories, blogPosts, blogPostVersions, pageDomains, users, type PostMadeFrom } from "@/lib/db/schema";
import { blockId } from "@/lib/design/document";
import { newId } from "@/lib/ids";
import { checkPost, newPostDocument, type PostDocument } from "./document";
import { samePost } from "./fingerprint";
import { BLOG_LIMITS, POST_REFUSE, RESERVED_SLUGS, type PostState } from "./words";
import { languagesNow } from "@/lib/languages/now";

/**
 * A save refuses only a document that cannot be read: what would stop it going live is refused when it is published,
 * never when it is saved.
 */

export type PostRow = typeof blogPosts.$inferSelect;
export type PostVersionRow = typeof blogPostVersions.$inferSelect;

const SLUG = /^[a-z0-9]([a-z0-9-]{0,78}[a-z0-9])?$/;
const refused = (v: unknown): v is Refused => typeof v === "object" && v !== null && "error" in v;
const given = (v: unknown) => v !== undefined && v !== null && v !== "";

export function postSlugFrom(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 76)
    .replace(/-+$/, "");
}

const reserved = (slug: string) => RESERVED_SLUGS.includes(slug);

async function slugTaken(dbx: DbOrTx, slug: string, except?: string): Promise<boolean> {
  const [row] = await dbx
    .select({ id: blogPosts.id })
    .from(blogPosts)
    .where(and(eq(blogPosts.slug, slug), isNull(blogPosts.archivedAt), except ? ne(blogPosts.id, except) : undefined))
    .limit(1);
  return Boolean(row);
}

async function freeSlug(dbx: DbOrTx, base: string, except?: string): Promise<string> {
  if (!reserved(base) && !(await slugTaken(dbx, base, except))) return base;
  for (let n = 2; n < 1000; n++) {
    const tried = `${base.slice(0, BLOG_LIMITS.slug - String(n).length - 1).replace(/-+$/, "")}-${n}`;
    if (!(await slugTaken(dbx, tried, except))) return tried;
  }
  return `${base.slice(0, 60)}-${blockId()}`;
}

async function untitledSlug(dbx: DbOrTx): Promise<string> {
  const [row] = await dbx.select({ n: count() }).from(blogPosts);
  return freeSlug(dbx, `post-${Number(row?.n ?? 0) + 1}`);
}

async function chosenSlug(dbx: DbOrTx, raw: unknown, except?: string): Promise<Refused | string> {
  const slug = typeof raw === "string" ? raw.trim() : "";
  if (!SLUG.test(slug)) return { error: POST_REFUSE.slug };
  if (reserved(slug)) return { error: POST_REFUSE.reserved(slug) };
  if (await slugTaken(dbx, slug, except)) return { error: POST_REFUSE.taken(slug) };
  return slug;
}

/** Its `#` links follow them. */
export function freshPostIds(doc: PostDocument): PostDocument {
  const copy = structuredClone(doc);
  const ids = new Map<string, string>();
  for (const block of copy.blocks) {
    const next = blockId();
    ids.set(block.id, next);
    block.id = next;
  }
  for (const block of copy.blocks) if ((block.type === "button" || block.type === "image") && block.href.startsWith("#") && ids.has(block.href.slice(1))) block.href = `#${ids.get(block.href.slice(1))}`;
  return copy;
}

function readDocument(input: unknown): PostDocument | Refused {
  const { document, problems } = checkPost(input);
  return document ?? { error: problems[0]?.sentence ?? "This is not a post this server can read." };
}

async function checkCategories(dbx: DbOrTx, raw: unknown): Promise<Refused | string[]> {
  const ids = Array.isArray(raw) ? raw.map(String) : [];
  if (!Array.isArray(raw)) return { error: "category_ids is a list of category ids." };
  if (ids.length > 3) return { error: "A post goes in at most 3 categories: the first is its section." };
  if (new Set(ids).size !== ids.length) return { error: "A post names each of its categories once." };
  const rows = ids.length ? await dbx.select({ id: blogCategories.id, name: blogCategories.name, archivedAt: blogCategories.archivedAt }).from(blogCategories).where(inArray(blogCategories.id, ids)) : [];
  for (const id of ids) {
    const row = rows.find((r) => r.id === id);
    if (!row) return { error: POST_REFUSE.noCategory(id) };
    if (row.archivedAt) return { error: POST_REFUSE.archivedCategory(row.name) };
  }
  return ids;
}

export interface CreatePostInput {
  headline?: unknown;
  document?: unknown;
  categoryIds?: unknown;
  slug?: unknown;
  fromPostId?: unknown;
  from?: { kind: "studio"; draftId: string };
}

/** It takes a transaction too, so the studio can make it inside its own. */
export async function createBlogPost(db: DbOrTx, by: User, input: CreatePostInput): Promise<Refused | PostRow> {
  if ([input.document, input.fromPostId].filter(given).length > 1 || (given(input.fromPostId) && (given(input.headline) || input.categoryIds !== undefined))) return { error: POST_REFUSE.oneSource };
  let doc: PostDocument;
  let made: string;
  let madeFrom: PostMadeFrom | null = null;
  if (given(input.fromPostId)) {
    const from = typeof input.fromPostId === "string" ? await getBlogPost(db, input.fromPostId) : null;
    if (!from) return { error: POST_REFUSE.notFound(String(input.fromPostId)) };
    doc = freshPostIds(from.draft);
    if (doc.head.headline) doc.head.headline = `Copy of ${doc.head.headline}`.slice(0, 140).trim();
    made = "copy";
    madeFrom = { kind: "copy", post_id: from.id };
  } else if (given(input.document)) {
    const read = readDocument(input.document);
    if (refused(read)) return read;
    doc = read;
    made = input.from?.kind === "studio" ? "studio" : "document";
  } else {
    doc = newPostDocument();
    doc.head.byline.name = by.kind === "person" ? (by.name ?? "").slice(0, 80) : "";
    made = input.from?.kind === "studio" ? "studio" : "new";
  }
  if (input.from?.kind === "studio") madeFrom = { kind: "studio", draft_id: input.from.draftId };
  if (given(input.headline)) {
    const headline = typeof input.headline === "string" ? input.headline.replace(/\s+/g, " ").trim() : "";
    if (headline.length > 140) return { error: "The headline is too long: at most 140 characters." };
    doc.head.headline = headline;
  }
  if (input.categoryIds !== undefined) {
    const ids = await checkCategories(db, input.categoryIds);
    if (refused(ids)) return ids;
    doc.head.categoryIds = ids;
  }
  let slug: string;
  if (given(input.slug)) {
    const chosen = await chosenSlug(db, input.slug);
    if (refused(chosen)) return chosen;
    slug = chosen;
  } else slug = doc.head.headline && postSlugFrom(doc.head.headline) ? await freeSlug(db, postSlugFrom(doc.head.headline)) : await untitledSlug(db);
  try {
    return await db.transaction(async (tx) => {
      const now = new Date();
      const [row] = await tx
        .insert(blogPosts)
        // In the company's default language; a translation says its own after.
        .values({ id: newId("bpo"), slug, headline: doc.head.headline, draft: doc, draftUpdatedAt: now, draftUpdatedBy: by.id, madeFrom, createdBy: by.id, createdAt: now, updatedAt: now, language: (await languagesNow(tx)).default })
        .returning();
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "blog_post.created", targetType: "blog_post", targetId: row!.id, meta: { from: made } });
      return row!;
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: POST_REFUSE.taken(slug) };
    throw err;
  }
}

export interface UpdatePostInput {
  document?: unknown;
  slug?: unknown;
  /** Refused when the draft changed since. */
  base?: unknown;
  /** Asked under the post's lock: refused when it is not. */
  still?: (post: PostRow) => boolean;
}

/** The address is fixed once the post is live or scheduled; the live post never changes on a save. */
export async function updateBlogPost(db: DbOrTx, by: User, id: string, input: UpdatePostInput): Promise<Refused | PostRow> {
  try {
    return await db.transaction(async (tx) => {
      const [current] = await tx.select().from(blogPosts).where(eq(blogPosts.id, id)).for("update").limit(1);
      if (!current) return { error: POST_REFUSE.notFound(id) };
      if (current.archivedAt) return { error: POST_REFUSE.archived };
      if (given(input.base)) {
        const base = new Date(String(input.base));
        if (Number.isNaN(base.getTime()) || base.getTime() !== current.draftUpdatedAt.getTime()) return { error: POST_REFUSE.stale };
      }
      if (input.still && !input.still(current)) return { error: POST_REFUSE.stale };
      const set: Partial<typeof blogPosts.$inferInsert> = {};
      if (input.slug !== undefined) {
        const wanted = typeof input.slug === "string" ? input.slug.trim() : "";
        if (wanted !== current.slug) {
          if (current.liveVersionId) return { error: POST_REFUSE.live };
          if (current.scheduledVersionId) return { error: POST_REFUSE.scheduled };
          // A person looks at a tool's ask at its address: it stays there while the ask is open.
          const [open] = await tx.select({ id: blogPostVersions.id }).from(blogPostVersions).where(and(eq(blogPostVersions.postId, id), isNotNull(blogPostVersions.askedAt), isNull(blogPostVersions.answeredAt))).limit(1);
          if (open) return { error: POST_REFUSE.asked };
          const chosen = await chosenSlug(tx, wanted, id);
          if (refused(chosen)) return chosen;
          set.slug = chosen;
        }
      }
      if (input.document !== undefined) {
        const read = readDocument(input.document);
        if (refused(read)) return read;
        if (!samePost(read, current.draft)) {
          set.draft = read;
          set.headline = read.head.headline;
        }
      }
      const fields = [set.slug !== undefined ? "address" : null, set.draft !== undefined ? "draft" : null].filter((f): f is string => f !== null);
      if (!fields.length) return current;
      const now = new Date();
      const [row] = await tx
        .update(blogPosts)
        .set({ ...set, ...(set.draft ? { draftUpdatedAt: now, draftUpdatedBy: by.id } : {}), updatedAt: now })
        .where(eq(blogPosts.id, id))
        .returning();
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "blog_post.updated", targetType: "blog_post", targetId: id, meta: { fields: fields.join(",") } });
      return row!;
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: POST_REFUSE.taken(typeof input.slug === "string" ? input.slug : "that") };
    throw err;
  }
}

export async function closeOpenPostAsk(tx: Tx, postId: string, by: User, now: Date): Promise<void> {
  await tx
    .update(blogPostVersions)
    .set({ answer: "closed", answeredAt: now, answeredBy: by.id })
    .where(and(eq(blogPostVersions.postId, postId), isNotNull(blogPostVersions.askedAt), isNull(blogPostVersions.answeredAt)));
}

/** Stopping is never held. */
export async function archivePost(db: DbOrTx, by: User, id: string): Promise<Refused | PostRow> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(blogPosts).where(eq(blogPosts.id, id)).for("update").limit(1);
    if (!current) return { error: POST_REFUSE.notFound(id) };
    if (current.archivedAt) return current;
    const now = new Date();
    await closeOpenPostAsk(tx, id, by, now);
    const live = current.liveVersionId !== null;
    const [row] = await tx
      .update(blogPosts)
      .set({
        archivedAt: now,
        archivedBy: by.id,
        liveVersionId: null,
        liveCategoryIds: [],
        scheduledVersionId: null,
        scheduledFor: null,
        scheduledBy: null,
        ...(live ? { unpublishedAt: now, unpublishedBy: by.id } : {}),
        updatedAt: now,
      })
      .where(eq(blogPosts.id, id))
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "blog_post.archived", targetType: "blog_post", targetId: id });
    return row!;
  });
}

/** A draft, never live; if its address was taken meanwhile, it takes the first free `-2`. */
export async function restorePost(db: DbOrTx, by: User, id: string): Promise<Refused | PostRow> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(blogPosts).where(eq(blogPosts.id, id)).for("update").limit(1);
    if (!current) return { error: POST_REFUSE.notFound(id) };
    if (!current.archivedAt) return current;
    const slug = await freeSlug(tx, current.slug, id);
    const [row] = await tx.update(blogPosts).set({ archivedAt: null, archivedBy: null, slug, updatedAt: new Date() }).where(eq(blogPosts.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "blog_post.restored", targetType: "blog_post", targetId: id });
    return row!;
  });
}

/** One post, archived or not, or null. */
export async function getBlogPost(dbx: DbOrTx, id: string): Promise<PostRow | null> {
  const [row] = await dbx.select().from(blogPosts).where(eq(blogPosts.id, id)).limit(1);
  return row ?? null;
}

export function postAddress(post: Pick<PostRow, "slug">, domain: { host: string } | null, baseUrl: string = env().BASE_URL): string {
  return domain ? `https://${domain.host}/${post.slug}` : `${baseUrl.replace(/\/+$/, "")}/b/${post.slug}`;
}

export interface PostView {
  post: PostRow;
  address: string;
  state: PostState;
  /** Null once it is live or scheduled again, or archived. */
  takenDownAt: Date | null;
  live: { id: string; number: number; document: PostDocument } | null;
  changedSinceLive: boolean;
  scheduled: { id: string; number: number; at: Date; by: string | null } | null;
  ask: { versionId: string; number: number; askedAt: Date; askedFor: Date | null; askedBy: string | null; askedByName: string | null; askedByAgent: boolean; note: string | null } | null;
  /** The draft's first category, as a chip names it, or null. */
  section: { id: string; name: string } | null;
}

const live = alias(blogPostVersions, "live");
const scheduled = alias(blogPostVersions, "scheduled");
const ask = alias(blogPostVersions, "ask");
const asker = alias(users, "asker");

async function views(dbx: DbOrTx, where: SQL | undefined, limit: number, offset = 0): Promise<PostView[]> {
  const [b] = await dbx.select({ host: pageDomains.host }).from(blog).leftJoin(pageDomains, eq(pageDomains.id, blog.domainId)).limit(1);
  const domain = b?.host ? { host: b.host } : null;
  const rows = await dbx
    .select({
      post: blogPosts,
      live: { id: live.id, number: live.number, document: live.document },
      scheduled: { id: scheduled.id, number: scheduled.number },
      ask: { id: ask.id, number: ask.number, askedAt: ask.askedAt, askedFor: ask.askedFor, askedBy: ask.askedBy, note: ask.askNote },
      askerName: asker.name,
      askerKind: asker.kind,
    })
    .from(blogPosts)
    .leftJoin(live, eq(live.id, blogPosts.liveVersionId))
    .leftJoin(scheduled, eq(scheduled.id, blogPosts.scheduledVersionId))
    .leftJoin(ask, and(eq(ask.postId, blogPosts.id), isNotNull(ask.askedAt), isNull(ask.answeredAt)))
    .leftJoin(asker, eq(asker.id, ask.askedBy))
    .where(where)
    .orderBy(desc(blogPosts.updatedAt), desc(blogPosts.id))
    .limit(limit)
    .offset(offset);
  const firstIds = [...new Set(rows.map((r) => r.post.draft.head.categoryIds[0]).filter((x): x is string => Boolean(x)))];
  const names = firstIds.length ? await dbx.select({ id: blogCategories.id, name: blogCategories.name }).from(blogCategories).where(inArray(blogCategories.id, firstIds)) : [];
  return rows.map((r) => {
    const liveVersion = r.live?.id ? { id: r.live.id, number: r.live.number, document: r.live.document } : null;
    const changed = liveVersion ? !samePost(liveVersion.document, r.post.draft) : false;
    const waiting = r.ask?.id
      ? { versionId: r.ask.id, number: r.ask.number, askedAt: r.ask.askedAt!, askedFor: r.ask.askedFor, askedBy: r.ask.askedBy, askedByName: r.askerName, askedByAgent: r.askerKind === "agent", note: r.ask.note }
      : null;
    const sched = r.scheduled?.id && r.post.scheduledFor ? { id: r.scheduled.id, number: r.scheduled.number, at: r.post.scheduledFor, by: r.post.scheduledBy } : null;
    const state: PostState = r.post.archivedAt ? "archived" : waiting ? "waiting" : sched && !liveVersion ? "scheduled" : liveVersion ? (changed ? "changed" : "live") : "draft";
    const first = r.post.draft.head.categoryIds[0];
    const section = first ? (names.find((n) => n.id === first) ?? null) : null;
    const takenDownAt = !r.post.archivedAt && !liveVersion && !sched ? r.post.unpublishedAt : null;
    return { post: r.post, address: postAddress(r.post, domain), state, takenDownAt, live: liveVersion, changedSinceLive: changed, scheduled: sched, ask: waiting, section };
  });
}

/** One post as its record reads it, or null. */
export async function postView(dbx: DbOrTx, id: string): Promise<PostView | null> {
  const [view] = await views(dbx, eq(blogPosts.id, id), 1);
  return view ?? null;
}

export async function postsById(dbx: DbOrTx, ids: readonly string[]): Promise<PostView[]> {
  return ids.length ? views(dbx, inArray(blogPosts.id, [...ids]), ids.length) : [];
}

export type PostListState = "live" | "scheduled" | "draft" | "taken_down" | "waiting" | "archived";
export const POST_LIST_STATES: readonly PostListState[] = ["live", "scheduled", "draft", "waiting", "archived"];

const OPEN_ASK = sql`EXISTS (SELECT 1 FROM blog_post_versions w WHERE w.post_id = ${blogPosts.id} AND w.asked_at IS NOT NULL AND w.answered_at IS NULL)`;

function stateWhere(state: PostListState | undefined, categoryId?: string): SQL | undefined {
  const where =
    state === "archived"
      ? isNotNull(blogPosts.archivedAt)
      : state === "live"
        ? and(isNull(blogPosts.archivedAt), isNotNull(blogPosts.liveVersionId))
        : state === "scheduled"
          ? and(isNull(blogPosts.archivedAt), isNotNull(blogPosts.scheduledVersionId))
          : state === "draft"
            ? and(isNull(blogPosts.archivedAt), isNull(blogPosts.liveVersionId), isNull(blogPosts.scheduledVersionId))
            : state === "taken_down"
              ? and(isNull(blogPosts.archivedAt), isNull(blogPosts.liveVersionId), isNull(blogPosts.scheduledVersionId), isNotNull(blogPosts.unpublishedAt))
            : state === "waiting"
              ? and(isNull(blogPosts.archivedAt), OPEN_ASK)
              : isNull(blogPosts.archivedAt);
  return categoryId ? and(where, sql`${blogPosts.draft}->'head'->'categoryIds' ? ${categoryId}`) : where;
}

/** With no state, every post that is not archived. */
export async function listBlogPosts(dbx: DbOrTx, opts: { state?: PostListState; categoryId?: string; limit?: number; offset?: number } = {}): Promise<PostView[]> {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 200));
  return views(dbx, stateWhere(opts.state, opts.categoryId), limit, Math.max(0, opts.offset ?? 0));
}

export async function countBlogPosts(dbx: DbOrTx): Promise<Record<PostListState | "all", number>> {
  const out = {} as Record<PostListState | "all", number>;
  for (const state of [...POST_LIST_STATES, "taken_down" as const, undefined]) out[state ?? "all"] = Number((await dbx.select({ n: count() }).from(blogPosts).where(stateWhere(state)))[0]?.n ?? 0);
  return out;
}

export interface PostVersionView {
  id: string;
  number: number;
  document: PostDocument;
  slug: string;
  madeAt: Date;
  madeBy: { id: string; name: string; agent: boolean } | null;
  publishedAt: Date | null;
  asked: { at: Date; by: { id: string; name: string; agent: boolean } | null; note: string | null; for: Date | null } | null;
  answer: { kind: NonNullable<PostVersionRow["answer"]>; at: Date | null; by: string | null; note: string | null } | null;
  live: boolean;
  scheduledFor: Date | null;
}

const maker = alias(users, "maker");
const answerer = alias(users, "answerer");

export async function listPostVersions(dbx: DbOrTx, postId: string): Promise<PostVersionView[]> {
  const rows = await dbx
    .select({ v: blogPostVersions, liveId: blogPosts.liveVersionId, scheduledId: blogPosts.scheduledVersionId, scheduledFor: blogPosts.scheduledFor, makerName: maker.name, makerKind: maker.kind, askerName: asker.name, askerKind: asker.kind, answererName: answerer.name })
    .from(blogPostVersions)
    .innerJoin(blogPosts, eq(blogPosts.id, blogPostVersions.postId))
    .leftJoin(maker, eq(maker.id, blogPostVersions.madeBy))
    .leftJoin(asker, eq(asker.id, blogPostVersions.askedBy))
    .leftJoin(answerer, eq(answerer.id, blogPostVersions.answeredBy))
    .where(eq(blogPostVersions.postId, postId))
    .orderBy(desc(blogPostVersions.number));
  const who = (id: string | null, name: string | null, kind: string | null) => (id ? { id, name: name ?? "Someone who has left", agent: kind === "agent" } : null);
  return rows.map(({ v, liveId, scheduledId, scheduledFor, makerName, makerKind, askerName, askerKind, answererName }) => ({
    id: v.id,
    number: v.number,
    document: v.document,
    slug: v.slug,
    madeAt: v.madeAt,
    madeBy: who(v.madeBy, makerName, makerKind),
    publishedAt: v.publishedAt,
    asked: v.askedAt ? { at: v.askedAt, by: who(v.askedBy, askerName, askerKind), note: v.askNote, for: v.askedFor } : null,
    answer: v.answer ? { kind: v.answer, at: v.answeredAt, by: answererName, note: v.answerNote } : null,
    live: liveId === v.id,
    scheduledFor: scheduledId === v.id ? scheduledFor : null,
  }));
}

/** Its live version, never a draft. */
export interface LivePost {
  id: string;
  headline: string;
  standfirst: string;
  cover: { src: string; alt: string } | null;
  url: string;
  firstPublishedAt: Date;
  document: PostDocument;
}

async function livePosts(dbx: DbOrTx, where: SQL | undefined, order: "newest" | "oldest", limit: number): Promise<LivePost[]> {
  const [b] = await dbx.select({ host: pageDomains.host }).from(blog).leftJoin(pageDomains, eq(pageDomains.id, blog.domainId)).limit(1);
  const domain = b?.host ? { host: b.host } : null;
  const rows = await dbx
    .select({ id: blogPosts.id, slug: blogPosts.slug, at: blogPosts.firstPublishedAt, document: blogPostVersions.document })
    .from(blogPosts)
    .innerJoin(blogPostVersions, eq(blogPostVersions.id, blogPosts.liveVersionId))
    .where(and(isNotNull(blogPosts.liveVersionId), isNotNull(blogPosts.firstPublishedAt), isNull(blogPosts.archivedAt), where))
    .orderBy(...(order === "newest" ? [desc(blogPosts.firstPublishedAt), desc(blogPosts.id)] : [blogPosts.firstPublishedAt, blogPosts.id]))
    .limit(limit);
  return rows.map((r) => {
    const doc = r.document as PostDocument;
    return {
      id: r.id,
      headline: doc.head.headline,
      standfirst: doc.head.standfirst,
      cover: doc.head.cover.src ? { src: doc.head.cover.src, alt: doc.head.cover.alt } : null,
      url: postAddress(r, domain),
      firstPublishedAt: r.at!,
      document: doc,
    };
  });
}

export function newestLivePosts(dbx: DbOrTx, limit: number): Promise<LivePost[]> {
  return livePosts(dbx, undefined, "newest", limit);
}

/** Null when it is not live. */
export async function livePost(dbx: DbOrTx, id: string): Promise<LivePost | null> {
  const [post] = await livePosts(dbx, eq(blogPosts.id, id), "newest", 1);
  return post ?? null;
}
