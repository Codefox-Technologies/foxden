import { and, eq, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { blogPostWentLive } from "@/lib/social/feed-drafts";
import { blogPostPublished } from "@/lib/outgoing-events/publishing";
import type { Refused } from "@/lib/access/manage";
import { actorOf, writeAudit, type Stopper } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { blogPosts, blogPostVersions } from "@/lib/db/schema";
import { notAgreedIn, quoteRefusal } from "@/lib/feedback/check";
import { testimonialsById } from "@/lib/feedback/testimonials";
import { WORDS_GATE } from "@/lib/feedback/words";
import { placeShowsForms } from "@/lib/forms/ask-pampas";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { tellPerson } from "@/lib/notifications/tell";
import type { Via } from "@/lib/outward/hold";
import type { PageBlock } from "@/lib/pages/document";
import { formIdsOf } from "@/lib/pages/findings";
import { onDayAt } from "@/lib/social/calendar-days";
import { placeholdersIn, placeholdersInDocument } from "@/lib/studio/placeholders";
import { isZone, zoneDate } from "@/lib/time/zones";
import { nameOf } from "@/lib/outward/asker";
import { ensureBlog } from "./blog";
import { checkPost, firstPostFix, plainWords, postTexts, type PostDocument } from "./document";
import { postFacts } from "./facts";
import { postFingerprint, samePost } from "./fingerprint";
import { publishRight } from "./hold";
import { tellPeople } from "./notify";
import { closeOpenPostAsk, type PostRow, type PostVersionRow } from "./posts";
import { BLOG_LIMITS, POST_REFUSE, PUBLISH_REFUSE, PUBLISH_WORDS, UNTITLED_POST } from "./words";

/**
 * The one way a post leaves its draft. Every publish, schedule and ask freezes the draft into a numbered version,
 * never changed after (a database trigger). A person's own carries the fingerprint of what their screen drew. Before
 * anything goes live the checks run again on the exact document.
 * A schedule is the approval: the version it froze is the one that goes, whatever the draft holds by then. Taking a
 * post off the schedule, unpublishing and archiving are never held.
 */

export const SCHEDULE_LEAST_MS = 2 * 60_000;
export const SCHEDULE_MOST_MS = 366 * 86_400_000;

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** A time a caller gave (an instant, or an ISO string with its offset), checked; null for "now". */
export function scheduleTime(raw: unknown, now: Date): Refused | Date | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const at = raw instanceof Date ? raw : typeof raw === "string" && INSTANT.test(raw.trim()) ? new Date(raw.trim()) : null;
  if (!at || Number.isNaN(at.getTime())) return { error: PUBLISH_REFUSE.time };
  if (at.getTime() < now.getTime() + SCHEDULE_LEAST_MS) return { error: PUBLISH_REFUSE.tooSoon };
  if (at.getTime() > now.getTime() + SCHEDULE_MOST_MS) return { error: PUBLISH_REFUSE.tooFar };
  return at;
}

/** On the clock it was chosen on (UTC when none was named). */
export function whenWords(at: Date, zone?: string | null): string {
  const z = zone && isZone(zone) ? zone : "UTC";
  return `${onDayAt(zoneDate(at, z))} ${z}`;
}

const noteOf = (raw: unknown): Refused | string | null => {
  const note = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (note.length > BLOG_LIMITS.note) return { error: PUBLISH_REFUSE.noteLong };
  return note || null;
};

async function locked(tx: Tx, id: string): Promise<PostRow | null> {
  const [row] = await tx.select().from(blogPosts).where(eq(blogPosts.id, id)).for("update").limit(1);
  return row ?? null;
}

async function openAsk(tx: DbOrTx, postId: string): Promise<PostVersionRow | null> {
  const [row] = await tx.select().from(blogPostVersions).where(and(eq(blogPostVersions.postId, postId), isNotNull(blogPostVersions.askedAt), isNull(blogPostVersions.answeredAt))).limit(1);
  return row ?? null;
}

const headlineOf = (doc: Pick<PostDocument, "head">) => doc.head.headline || UNTITLED_POST;

/** Kept on the version so the public routes can tell a post that shows one. */
const guideIdsOf = (doc: Pick<PostDocument, "blocks">): string[] => [
  ...new Set(
    (doc.blocks as ReadonlyArray<{ type: string; guideId?: unknown }>).flatMap((b) => (b.type === "guide" && typeof b.guideId === "string" && b.guideId ? [b.guideId] : [])),
  ),
];

/** Each quote of a testimonial goes by its agreement; loose words not agreed stop it. */
async function postWordsStop(dbx: DbOrTx, doc: PostDocument): Promise<string | null> {
  const quoted = doc.blocks.flatMap((b, i) => (b.type === "quote" && b.testimonialId ? [{ b, where: `The quote (block ${i + 1})` }] : []));
  const byId = await testimonialsById(dbx, [...new Set(quoted.map((q) => q.b.testimonialId!))]);
  for (const { b, where } of quoted) {
    const refusal = quoteRefusal(byId.get(b.testimonialId!) ?? null, { where, words: plainWords(b.content), attribution: b.attribution });
    if (refusal) return refusal;
  }
  const [hit] = await notAgreedIn(dbx, postTexts(doc));
  return hit ? (hit.archived ? WORDS_GATE.looseArchived("post", hit.who) : PUBLISH_REFUSE.looseWords(hit.who)) : null;
}

export function postPlaceholders(doc: PostDocument): string[] {
  const h = doc.head;
  const captions = doc.blocks.flatMap((b) => (b.type === "image" && b.caption ? [b.caption] : []));
  return [...new Set([...placeholdersIn([h.headline, h.standfirst, h.cover.alt, h.cover.caption, h.byline.about, doc.settings.title, doc.settings.description, ...captions].join("\n")), ...placeholdersInDocument(doc.blocks)])];
}

export async function postBlocker(db: DbOrTx, doc: PostDocument): Promise<string | null> {
  const { problems } = checkPost(doc, { facts: await postFacts(db as Db, doc) });
  const fix = firstPostFix(problems) ?? (await postWordsStop(db, doc));
  if (fix) return PUBLISH_REFUSE.cannotGoLive(fix);
  const found = postPlaceholders(doc);
  return found.length ? PUBLISH_REFUSE.placeholders(found) : null;
}

async function failure(db: DbOrTx, doc: PostDocument): Promise<string | null> {
  const { problems } = checkPost(doc, { facts: await postFacts(db as Db, doc) });
  const fix = firstPostFix(problems) ?? (await postWordsStop(db, doc));
  if (fix) return fix;
  const found = postPlaceholders(doc);
  return found.length ? PUBLISH_REFUSE.placeholders(found) : null;
}

export async function freezeVersion(
  tx: Tx,
  post: Pick<PostRow, "id">,
  doc: PostDocument,
  slug: string,
  opts: { by: string | null; now: Date; ask?: { by: string; at: Date | null; note: string | null } },
): Promise<PostVersionRow> {
  const [{ next }] = (await tx.execute(sql`SELECT coalesce(max(number), 0)::int + 1 AS next FROM blog_post_versions WHERE post_id = ${post.id}`)) as unknown as Array<{ next: number }>;
  const [version] = await tx
    .insert(blogPostVersions)
    .values({
      id: newId("bpv"),
      postId: post.id,
      number: Number(next),
      document: doc,
      slug,
      formIds: formIdsOf({ blocks: doc.blocks as PageBlock[] }),
      guideIds: guideIdsOf(doc),
      madeBy: opts.by,
      madeAt: opts.now,
      ...(opts.ask ? { askedBy: opts.ask.by, askedAt: opts.now, askedFor: opts.ask.at, askNote: opts.ask.note } : {}),
    })
    .returning();
  return version!;
}

/**
 * The one writer of a post going live. `live_category_ids` is what a category's page, "More from" and the sitemap
 * read; the first time it went live is kept for good.
 */
export async function goLive(tx: Tx, post: Pick<PostRow, "id" | "firstPublishedAt">, version: Pick<PostVersionRow, "id" | "document" | "publishedAt">, by: string | null, now: Date): Promise<PostRow> {
  await tx.update(blogPostVersions).set({ publishedAt: version.publishedAt ?? now }).where(eq(blogPostVersions.id, version.id));
  const [row] = await tx
    .update(blogPosts)
    .set({
      liveVersionId: version.id,
      liveCategoryIds: version.document.head.categoryIds,
      firstPublishedAt: post.firstPublishedAt ?? now,
      publishedAt: now,
      publishedBy: by,
      scheduledVersionId: null,
      scheduledFor: null,
      scheduledBy: null,
      updatedAt: now,
    })
    .where(eq(blogPosts.id, post.id))
    .returning();
  if (!post.firstPublishedAt) await blogPostWentLive(tx, post.id, now);
  // The first post on the blog's own address brings its end-of-post form there too.
  await placeShowsForms(tx, post.id);
  return row!;
}

/** The minute's tick is the safety net under it. */
async function queueDue(tx: Tx, versionId: string, at: Date): Promise<void> {
  await enqueueJob(tx, "blog.publish_due", { versionId }, { runAt: at, idempotencyKey: `blog.publish_due:${versionId}:${at.toISOString()}` });
}

async function setSchedule(tx: Tx, postId: string, versionId: string, at: Date, by: string, now: Date): Promise<PostRow> {
  const [row] = await tx.update(blogPosts).set({ scheduledVersionId: versionId, scheduledFor: at, scheduledBy: by, updatedAt: now }).where(eq(blogPosts.id, postId)).returning();
  await queueDue(tx, versionId, at);
  return row!;
}

export type PublishOutcome = { outcome: "published" | "scheduled" | "asked"; post: PostRow; version: PostVersionRow; at: Date | null };

export interface PublishInput {
  via: Via;
  at?: unknown;
  /** For the words a person reads. */
  zone?: unknown;
  /** Always sent by a screen; optional from a tool. */
  fingerprint?: unknown;
  note?: unknown;
}

/** A person's own publish or schedule closes an ask that waits, and replaces any schedule the post had. */
export async function publishBlogPost(db: Db, by: User, id: string, input: PublishInput, now: Date = new Date()): Promise<Refused | PublishOutcome> {
  const note = noteOf(input.note);
  if (note && typeof note === "object") return note;
  const at = scheduleTime(input.at, now);
  if (at && "error" in at) return at;
  const zone = typeof input.zone === "string" && input.zone ? input.zone : null;
  if (zone && !isZone(zone)) return { error: PUBLISH_REFUSE.zone };
  const right = await publishRight(db, by, input.via);
  // A tool can make posts before anyone opened Blog.
  await ensureBlog(db);
  return db.transaction(async (tx): Promise<Refused | PublishOutcome> => {
    const post = await locked(tx, id);
    if (!post) return { error: POST_REFUSE.notFound(id) };
    if (post.archivedAt) return { error: POST_REFUSE.archived };
    const given = typeof input.fingerprint === "string" ? input.fingerprint : "";
    if (input.via === "screen" && given !== postFingerprint(post)) return { error: PUBLISH_REFUSE.changed };
    if (input.via === "tool" && given !== "" && given !== postFingerprint(post)) return { error: PUBLISH_REFUSE.changed };
    const waiting = await openAsk(tx, id);
    if (right === "ask" && waiting) return { error: PUBLISH_REFUSE.waitsAlready };
    const stops = await postBlocker(tx, post.draft);
    if (stops) return { error: stops };
    if (right === "publish" && post.liveVersionId) {
      const [live] = await tx.select({ document: blogPostVersions.document, slug: blogPostVersions.slug }).from(blogPostVersions).where(eq(blogPostVersions.id, post.liveVersionId)).limit(1);
      if (live && samePost(live.document, post.draft) && live.slug === post.slug) return { error: PUBLISH_REFUSE.nothingNew };
    }
    const meta = { via: input.via, ...(at ? { at: at.toISOString() } : {}) };
    if (right === "ask") {
      const version = await freezeVersion(tx, post, post.draft, post.slug, { by: by.id, now, ask: { by: by.id, at, note: typeof note === "string" ? note : null } });
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "blog_post.asked", targetType: "blog_post", targetId: id, meta: { version: version.number, ...meta } });
      await tellPeople(tx, {
        topic: "asks",
        tone: "warning",
        title: `${PUBLISH_WORDS.asked(await nameOf(tx, by.id), headlineOf(post.draft))}${at ? ` (at ${whenWords(at, zone)})` : ""}`,
        body: PUBLISH_WORDS.askedBody,
        href: `/blog/${id}`,
        groupKey: `blog-post-asked:${id}`,
      });
      return { outcome: "asked", post, version, at };
    }
    const version = await freezeVersion(tx, post, post.draft, post.slug, { by: by.id, now });
    if (waiting) await closeOpenPostAsk(tx, id, by, now);
    if (at) {
      const row = await setSchedule(tx, id, version.id, at, by.id, now);
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "blog_post.scheduled", targetType: "blog_post", targetId: id, meta: { version: version.number, ...meta } });
      return { outcome: "scheduled", post: row, version, at };
    }
    const row = await goLive(tx, post, version, by.id, now);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "blog_post.published", targetType: "blog_post", targetId: id, meta: { version: version.number, ...meta, ...(post.scheduledVersionId ? { unscheduled: true } : {}) } });
    await blogPostPublished(tx, { id, title: headlineOf(version.document) }, version.number, { scheduled: false, by: by.id, now });
    return { outcome: "published", post: row, version: { ...version, publishedAt: now }, at: null };
  });
}

async function askedVersion(tx: Tx, versionId: string): Promise<Refused | { post: PostRow; version: PostVersionRow }> {
  const [version] = typeof versionId === "string" && versionId ? await tx.select().from(blogPostVersions).where(eq(blogPostVersions.id, versionId)).limit(1) : [];
  if (!version) return { error: PUBLISH_REFUSE.noLongerWaiting };
  const post = await locked(tx, version.postId);
  const [fresh] = await tx.select().from(blogPostVersions).where(eq(blogPostVersions.id, versionId)).for("update").limit(1);
  if (!post || !fresh || post.archivedAt || !fresh.askedAt || fresh.answeredAt) return { error: PUBLISH_REFUSE.noLongerWaiting };
  return { post, version: fresh };
}

/**
 * Exactly the version asked for, whatever the draft holds now. A person's act: no tool does this. The checks run
 * again on it.
 */
export async function publishAskedPost(db: Db, by: User, versionId: string, now: Date = new Date()): Promise<Refused | PublishOutcome> {
  if (by.kind !== "person") return { error: PUBLISH_REFUSE.personOnly };
  await ensureBlog(db);
  return db.transaction(async (tx): Promise<Refused | PublishOutcome> => {
    const found = await askedVersion(tx, versionId);
    if ("error" in found) return found;
    const { post, version } = found;
    // An address that moved since is not what the person looked at.
    if (version.slug !== post.slug) return { error: PUBLISH_REFUSE.slugMoved };
    const stops = await postBlocker(tx, version.document);
    if (stops) return { error: stops };
    // Never before the time asked for.
    const later = version.askedFor && version.askedFor.getTime() > now.getTime() ? version.askedFor : null;
    const [answered] = await tx.update(blogPostVersions).set({ answer: later ? "scheduled" : "published", answeredAt: now, answeredBy: by.id }).where(eq(blogPostVersions.id, versionId)).returning();
    const headline = headlineOf(version.document);
    const person = await nameOf(tx, by.id);
    const meta = { version: version.number, asked_by: version.askedBy, ...(later ? { at: later.toISOString() } : {}) };
    if (later) {
      const row = await setSchedule(tx, post.id, version.id, later, by.id, now);
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "blog_post.ask_published", targetType: "blog_post", targetId: post.id, meta });
      await tellPerson(tx, version.askedBy, { topic: "answers", tone: "success", title: PUBLISH_WORDS.scheduled(person, headline), body: `Version ${version.number}, as you asked, goes live ${whenWords(later)}.`, href: `/blog/${post.id}` }, by.id);
      return { outcome: "scheduled", post: row, version: answered!, at: later };
    }
    const row = await goLive(tx, post, answered!, by.id, now);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "blog_post.ask_published", targetType: "blog_post", targetId: post.id, meta });
    await blogPostPublished(tx, { id: post.id, title: headline }, version.number, { scheduled: false, by: by.id, now });
    await tellPerson(tx, version.askedBy, { topic: "answers", tone: "success", title: PUBLISH_WORDS.published(person, headline), body: `Version ${version.number}, as you asked, is live.`, href: `/blog/${post.id}` }, by.id);
    return { outcome: "published", post: row, version: { ...answered!, publishedAt: now }, at: null };
  });
}

export async function sendBackPost(db: Db, by: User, versionId: string, reason: unknown, now: Date = new Date()): Promise<Refused | { post: PostRow; version: PostVersionRow }> {
  if (by.kind !== "person") return { error: PUBLISH_REFUSE.personOnly };
  const why = typeof reason === "string" ? reason.replace(/\s+/g, " ").trim() : "";
  if (!why) return { error: PUBLISH_REFUSE.sayWhy };
  if (why.length > BLOG_LIMITS.reason) return { error: PUBLISH_REFUSE.reasonLong };
  return db.transaction(async (tx): Promise<Refused | { post: PostRow; version: PostVersionRow }> => {
    const found = await askedVersion(tx, versionId);
    if ("error" in found) return found;
    const { post, version } = found;
    const [answered] = await tx.update(blogPostVersions).set({ answer: "sent_back", answeredAt: now, answeredBy: by.id, answerNote: why }).where(eq(blogPostVersions.id, versionId)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "blog_post.sent_back", targetType: "blog_post", targetId: post.id, meta: { version: version.number } });
    await tellPerson(tx, version.askedBy, { topic: "answers", tone: "warning", title: PUBLISH_WORDS.sentBack(await nameOf(tx, by.id), headlineOf(version.document)), body: why, href: `/blog/${post.id}` }, by.id);
    return { post, version: answered! };
  });
}

export const scheduleFingerprint = (post: Pick<PostRow, "scheduledVersionId" | "scheduledFor">): string => `${post.scheduledVersionId ?? ""}@${post.scheduledFor?.toISOString() ?? ""}`;

export type MoveOutcome = { outcome: "moved" | "asked"; post: PostRow; version: PostVersionRow; at: Date };

/**
 * A tool's while the hold is on asks (a new version with the scheduled one's document), and the schedule stays as it
 * was until a person publishes the ask.
 */
export async function moveScheduledPost(db: Db, by: User, id: string, to: { at: unknown; fingerprint?: unknown; note?: unknown; zone?: unknown }, via: Via, now: Date = new Date()): Promise<Refused | MoveOutcome> {
  const at = scheduleTime(to.at, now);
  if (!at) return { error: PUBLISH_REFUSE.time };
  if ("error" in at) return at;
  const note = noteOf(to.note);
  if (note && typeof note === "object") return note;
  const zone = typeof to.zone === "string" && isZone(to.zone) ? to.zone : null;
  const right = await publishRight(db, by, via);
  return db.transaction(async (tx): Promise<Refused | MoveOutcome> => {
    const post = await locked(tx, id);
    if (!post) return { error: POST_REFUSE.notFound(id) };
    if (post.archivedAt) return { error: POST_REFUSE.archived };
    if (!post.scheduledVersionId || !post.scheduledFor) return { error: PUBLISH_REFUSE.notScheduled };
    if (typeof to.fingerprint === "string" && to.fingerprint && to.fingerprint !== scheduleFingerprint(post)) return { error: PUBLISH_REFUSE.scheduleChanged };
    const [scheduled] = await tx.select().from(blogPostVersions).where(eq(blogPostVersions.id, post.scheduledVersionId)).limit(1);
    if (right === "ask") {
      if (await openAsk(tx, id)) return { error: PUBLISH_REFUSE.waitsAlready };
      const version = await freezeVersion(tx, post, scheduled!.document, scheduled!.slug, { by: by.id, now, ask: { by: by.id, at, note: typeof note === "string" ? note : null } });
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "blog_post.asked", targetType: "blog_post", targetId: id, meta: { version: version.number, at: at.toISOString(), via, move: true } });
      await tellPeople(tx, {
        topic: "asks",
        tone: "warning",
        title: `${PUBLISH_WORDS.asked(await nameOf(tx, by.id), headlineOf(scheduled!.document))} (at ${whenWords(at, zone)})`,
        body: "It asks to move the post's schedule. It waits for you: publish it at that time, or send it back with a reason.",
        href: `/blog/${id}`,
        groupKey: `blog-post-asked:${id}`,
      });
      return { outcome: "asked", post, version, at };
    }
    const row = await setSchedule(tx, id, post.scheduledVersionId, at, by.id, now);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "blog_post.moved", targetType: "blog_post", targetId: id, meta: { version: scheduled!.number, at: at.toISOString(), via } });
    return { outcome: "moved", post: row, version: scheduled!, at };
  });
}

/** Never held. */
export async function unschedulePost(db: Db, by: Stopper, id: string, now: Date = new Date()): Promise<Refused | { post: PostRow; changed: boolean }> {
  return db.transaction(async (tx) => {
    const post = await locked(tx, id);
    if (!post) return { error: POST_REFUSE.notFound(id) };
    if (!post.scheduledVersionId) return { post, changed: false };
    const [{ number } = { number: 0 }] = await tx.select({ number: blogPostVersions.number }).from(blogPostVersions).where(eq(blogPostVersions.id, post.scheduledVersionId)).limit(1);
    const [row] = await tx.update(blogPosts).set({ scheduledVersionId: null, scheduledFor: null, scheduledBy: null, updatedAt: now }).where(eq(blogPosts.id, id)).returning();
    await writeAudit(tx, { actor: actorOf(by), action: "blog_post.unscheduled", targetType: "blog_post", targetId: id, meta: { version: number } });
    return { post: row!, changed: true };
  });
}

/** Never held; its first date is kept. */
export async function unpublishPost(db: Db, by: Stopper, id: string, now: Date = new Date()): Promise<Refused | { post: PostRow; changed: boolean }> {
  return db.transaction(async (tx) => {
    const post = await locked(tx, id);
    if (!post) return { error: POST_REFUSE.notFound(id) };
    if (!post.liveVersionId) return { post, changed: false };
    const [row] = await tx.update(blogPosts).set({ liveVersionId: null, liveCategoryIds: [], unpublishedAt: now, unpublishedBy: by?.id ?? null, updatedAt: now }).where(eq(blogPosts.id, id)).returning();
    await writeAudit(tx, { actor: actorOf(by), action: "blog_post.unpublished", targetType: "blog_post", targetId: id });
    return { post: row!, changed: true };
  });
}

/** Nothing goes live. */
export async function restorePostVersion(db: Db, by: User, id: string, number: unknown, now: Date = new Date()): Promise<Refused | PostRow> {
  const n = typeof number === "number" ? number : Number(number);
  return db.transaction(async (tx) => {
    const post = await locked(tx, id);
    if (!post) return { error: POST_REFUSE.notFound(id) };
    if (post.archivedAt) return { error: POST_REFUSE.archived };
    const [version] = Number.isInteger(n) && n > 0 ? await tx.select().from(blogPostVersions).where(and(eq(blogPostVersions.postId, id), eq(blogPostVersions.number, n))).limit(1) : [];
    if (!version) return { error: PUBLISH_REFUSE.noVersion(String(number)) };
    if (samePost(version.document, post.draft)) return post;
    const [row] = await tx.update(blogPosts).set({ draft: version.document, headline: version.document.head.headline, draftUpdatedAt: now, draftUpdatedBy: by.id, updatedAt: now }).where(eq(blogPosts.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "blog_post.version_restored", targetType: "blog_post", targetId: id, meta: { version: n } });
    return row!;
  });
}

/**
 * Under the post's lock, only while the post is still scheduled with this version and its time has passed: the checks
 * run again; with a `fix` the schedule ends and whoever scheduled it hears why, once.
 */
export async function publishDue(db: Db, versionId: string, now: Date = new Date()): Promise<"published" | "failed" | "not_due" | "gone"> {
  await ensureBlog(db);
  return db.transaction(async (tx) => {
    const [post] = await tx.select().from(blogPosts).where(and(eq(blogPosts.scheduledVersionId, versionId), isNull(blogPosts.archivedAt))).for("update").limit(1);
    if (!post || !post.scheduledFor) return "gone";
    if (post.scheduledFor.getTime() > now.getTime()) return "not_due";
    const [version] = await tx.select().from(blogPostVersions).where(eq(blogPostVersions.id, versionId)).limit(1);
    if (!version) return "gone";
    const fix = await failure(tx, version.document);
    const meta = { version: version.number, scheduled_by: post.scheduledBy, at: post.scheduledFor.toISOString() };
    if (fix) {
      await tx.update(blogPosts).set({ scheduledVersionId: null, scheduledFor: null, scheduledBy: null, updatedAt: now }).where(eq(blogPosts.id, post.id));
      await writeAudit(tx, { actor: { type: "system" }, action: "blog_post.schedule_failed", targetType: "blog_post", targetId: post.id, meta });
      await tellPerson(tx, post.scheduledBy, { topic: "trouble", tone: "danger", title: PUBLISH_WORDS.failed(headlineOf(version.document)), body: PUBLISH_WORDS.failedBody(fix), href: `/blog/${post.id}`, groupKey: `blog-post-failed:${version.id}` });
      return "failed";
    }
    await goLive(tx, post, version, post.scheduledBy, now);
    await writeAudit(tx, { actor: { type: "system" }, action: "blog_post.published", targetType: "blog_post", targetId: post.id, meta: { ...meta, via: "schedule" } });
    await blogPostPublished(tx, { id: post.id, title: headlineOf(version.document) }, version.number, { scheduled: true, by: post.scheduledBy, now });
    return "published";
  });
}

export async function duePosts(dbx: DbOrTx, now: Date): Promise<Array<{ postId: string; versionId: string }>> {
  const rows = await dbx
    .select({ postId: blogPosts.id, versionId: blogPosts.scheduledVersionId })
    .from(blogPosts)
    .where(and(isNotNull(blogPosts.scheduledVersionId), lte(blogPosts.scheduledFor, now), isNull(blogPosts.archivedAt)));
  return rows.filter((r): r is { postId: string; versionId: string } => r.versionId !== null);
}

export const DUE_BACKOFF_MS = 30 * 60_000;

async function lastDueJobs(dbx: DbOrTx, versionIds: readonly string[]): Promise<Map<string, { open: boolean; status: string; createdAt: Date; lastError: string | null }>> {
  if (versionIds.length === 0) return new Map();
  const rows = (await dbx.execute(sql`
    SELECT DISTINCT ON (payload->>'versionId') payload->>'versionId' AS version_id, status, created_at, last_error,
      bool_or(status IN ('pending', 'running')) OVER (PARTITION BY payload->>'versionId') AS open
    FROM job_outbox WHERE kind = 'blog.publish_due' AND payload->>'versionId' IN ${[...versionIds]}
    ORDER BY payload->>'versionId', created_at DESC`)) as unknown as Array<{ version_id: string; status: string; created_at: Date | string; last_error: string | null; open: boolean }>;
  return new Map(rows.map((r) => [r.version_id, { open: Boolean(r.open), status: r.status, createdAt: new Date(r.created_at), lastError: r.last_error }]));
}

/**
 * None whose own job is still pending or running, and none whose last try failed less than half an hour ago, so a
 * version that keeps throwing is not tried every minute.
 */
export async function duePostsToTry(dbx: DbOrTx, now: Date): Promise<Array<{ postId: string; versionId: string }>> {
  const due = await duePosts(dbx, now);
  const last = await lastDueJobs(dbx, due.map((d) => d.versionId));
  return due.filter((d) => {
    const j = last.get(d.versionId);
    if (!j) return true;
    if (j.open) return false;
    if ((j.status === "failed" || j.status === "dead") && now.getTime() - j.createdAt.getTime() < DUE_BACKOFF_MS) return false;
    return true;
  });
}

export async function failingSchedules(dbx: DbOrTx, now: Date = new Date()): Promise<Array<{ postId: string; headline: string; error: string | null }>> {
  const due = await duePosts(dbx, now);
  const last = await lastDueJobs(dbx, due.map((d) => d.versionId));
  const failing = due.filter((d) => !last.get(d.versionId)?.open && ["failed", "dead"].includes(last.get(d.versionId)?.status ?? ""));
  if (failing.length === 0) return [];
  const heads = await dbx.select({ id: blogPosts.id, headline: blogPosts.headline }).from(blogPosts).where(inArray(blogPosts.id, failing.map((f) => f.postId)));
  return failing.map((f) => ({ postId: f.postId, headline: heads.find((h) => h.id === f.postId)?.headline || UNTITLED_POST, error: last.get(f.versionId)?.lastError ?? null }));
}
