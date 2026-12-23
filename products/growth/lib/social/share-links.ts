import { issueLinkToken, linkTokenDigest } from "@codefox/shared/auth/link-token.ts";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { actorOf, writeAudit, type Stopper } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { postNotes, posts, postShareLinks, users } from "@/lib/db/schema";
import type { SharedPost } from "@/lib/db/schema/social";
import { newId } from "@/lib/ids";
import { tellPerson } from "@/lib/notifications/tell";
import { madeByTool, mustAsk, type Via } from "@/lib/outward/hold";
import { visitorKeys } from "@/lib/pages/visits";
import { getPost, type PostView } from "./posts";
import { tellDeciders } from "./notify";
import { snapshotOf } from "./share-snapshot";
import { COMMENT_REFUSE, SHARE_DEFAULT_DAYS, SHARE_LIMITS, SHARE_MAX_DAYS, SHARE_REFUSE } from "./share-words";

/**
 * The token is shown once and kept as its digest. A tool's link waits for a person while the hold is on, and has no
 * token until a person releases it. The reader sees the post as a person approved it (`shown`): a later change shows
 * only when a person says so. The reader can only comment.
 */

export type ShareLinkRow = typeof postShareLinks.$inferSelect;
const DAY = 86_400_000;
const KEEP_DAYS = 90;

/** A post on a person's own account is theirs to share; a company post, anyone's. */
export const mayShare = (by: Pick<User, "id">, post: { ownerId: string | null }): boolean => !post.ownerId || post.ownerId === by.id;
const mayStop = (by: User, post: { ownerId: string | null }): boolean => mayShare(by, post) || (canManage(by) && by.kind !== "agent");

export const sharePath = (token: string): string => `/post-preview/${token}`;
export const shareUrl = (token: string): string => `${env().BASE_URL}${sharePath(token)}`;

export interface ShareLinkView {
  id: string;
  state: "waiting" | "on" | "ended" | "off";
  days: number;
  endsAt: Date | null;
  createdAt: Date;
  madeBy: string;
  byAgent: boolean;
  note: string;
  reason: string | null;
  /** Since what the reader sees. */
  changed: boolean;
}

const stateOf = (r: Pick<ShareLinkRow, "state" | "endsAt">, now: Date): ShareLinkView["state"] =>
  r.state === "revoked" ? "off" : r.state === "waiting" ? "waiting" : r.endsAt && r.endsAt <= now ? "ended" : "on";

export async function listShareLinks(dbx: DbOrTx, post: PostView, now: Date = new Date()): Promise<ShareLinkView[]> {
  const rows = await dbx.select({ l: postShareLinks, name: users.name }).from(postShareLinks).leftJoin(users, eq(users.id, postShareLinks.createdBy)).where(eq(postShareLinks.postId, post.id)).orderBy(desc(postShareLinks.createdAt), desc(postShareLinks.id)).limit(50);
  const print = snapshotOf(post).print;
  return rows.map(({ l, name }) => ({
    id: l.id,
    state: stateOf(l, now),
    days: l.days,
    endsAt: l.endsAt,
    createdAt: l.createdAt,
    madeBy: name ?? "A former member",
    byAgent: l.byAgent,
    note: l.note,
    reason: l.reason,
    changed: stateOf(l, now) === "on" && !!l.shown && l.shown.print !== print,
  }));
}

function readDays(raw: unknown): number | Refused {
  if (raw === undefined || raw === null || raw === "") return SHARE_DEFAULT_DAYS;
  const days = Number(raw);
  return Number.isInteger(days) && days >= 1 && days <= SHARE_MAX_DAYS ? days : { error: SHARE_REFUSE.days };
}

async function sharable(dbx: DbOrTx, by: User, postId: string): Promise<PostView | Refused> {
  const post = await getPost(dbx, by, postId);
  if (!post) return { error: SHARE_REFUSE.post };
  if (!mayShare(by, post)) return { error: SHARE_REFUSE.who };
  return post;
}

/** `seen` is the print the person's page drew: a post changed since is refused. */
export async function createShareLink(
  db: Db,
  by: User,
  postId: string,
  input: { days?: unknown; note?: unknown; seen?: string },
  via: Via,
  now: Date = new Date(),
): Promise<Refused | { id: string; waits: boolean; url: string | null; endsAt: Date | null }> {
  const post = await sharable(db, by, postId);
  if ("error" in post) return post;
  const days = readDays(input.days);
  if (typeof days === "object") return days;
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (note.length > SHARE_LIMITS.note) return { error: SHARE_REFUSE.note };
  const shown = snapshotOf(post);
  if (!shown.accounts.length) return { error: SHARE_REFUSE.nothing };
  if (input.seen !== undefined && input.seen !== shown.print) return { error: SHARE_REFUSE.stale };
  return db.transaction(async (tx) => {
    // Locked, so two presses at once cannot pass the limit together.
    await tx.select({ id: posts.id }).from(posts).where(eq(posts.id, postId)).for("update");
    const [{ n } = { n: 0 }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(postShareLinks)
      .where(and(eq(postShareLinks.postId, postId), or(eq(postShareLinks.state, "waiting"), and(eq(postShareLinks.state, "live"), gt(postShareLinks.endsAt, now)))));
    if (n >= SHARE_LIMITS.liveLinks) return { error: SHARE_REFUSE.many };
    const waits = await mustAsk(tx, by, via);
    const issued = waits ? null : issueLinkToken(days * DAY, now);
    const id = newId("psl");
    await tx.insert(postShareLinks).values({
      id,
      postId,
      days,
      note,
      byAgent: madeByTool(by, via),
      createdBy: by.id,
      createdAt: now,
      ...(issued ? { state: "live" as const, tokenDigest: issued.digest, endsAt: issued.expiresAt, shown, releasedBy: madeByTool(by, via) ? null : by.id, releasedAt: now } : { state: "waiting" as const }),
    });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: waits ? "post.share_asked" : "post.share_created", targetType: "post", targetId: postId, meta: { days, ...(madeByTool(by, via) ? { by_agent: true } : {}) } });
    if (waits) await tellDeciders(tx, post, { topic: "asks", tone: "accent", title: `${by.name || "An assistant"} asks to share "${post.name}" by link`, body: note || "Nobody outside sees it until a person releases it.", href: `/posts/${postId}#share`, groupKey: `post-share:${postId}:ask` });
    return { id, waits, url: issued ? shareUrl(issued.token) : null, endsAt: issued?.expiresAt ?? null };
  });
}

async function linkOf(dbx: DbOrTx, by: User, id: string): Promise<{ link: ShareLinkRow; post: PostView } | null> {
  const [link] = await dbx.select().from(postShareLinks).where(eq(postShareLinks.id, id)).limit(1);
  const post = link ? await getPost(dbx, by, link.postId) : null;
  return link && post ? { link, post } : null;
}

/** Bound to the post as their page drew it. Its address is answered once. */
export async function releaseShareLink(db: Db, by: User, id: string, input: { seen: string }, via: Via, now: Date = new Date()): Promise<Refused | { url: string; endsAt: Date; postId: string }> {
  if (by.kind === "agent" || via === "tool") return { error: SHARE_REFUSE.person };
  const found = await linkOf(db, by, id);
  if (!found) return { error: SHARE_REFUSE.notFound };
  if (!mayShare(by, found.post)) return { error: SHARE_REFUSE.who };
  const shown = snapshotOf(found.post);
  if (!shown.accounts.length) return { error: SHARE_REFUSE.nothing };
  if (input.seen !== shown.print) return { error: SHARE_REFUSE.stale };
  const issued = issueLinkToken(found.link.days * DAY, now);
  return db.transaction(async (tx) => {
    const [done] = await tx
      .update(postShareLinks)
      .set({ state: "live", tokenDigest: issued.digest, endsAt: issued.expiresAt, shown, releasedBy: by.id, releasedAt: now })
      .where(and(eq(postShareLinks.id, id), eq(postShareLinks.state, "waiting")))
      .returning({ id: postShareLinks.id });
    if (!done) return { error: SHARE_REFUSE.notWaiting };
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.share_released", targetType: "post", targetId: found.post.id, meta: { days: found.link.days } });
    await tellPerson(tx, found.link.createdBy, { topic: "answers", tone: "success", title: `The link for "${found.post.name}" was released`, href: `/posts/${found.post.id}#share` }, by.id);
    return { url: shareUrl(issued.token), endsAt: issued.expiresAt, postId: found.post.id };
  });
}

/** A person's, bound to what their page drew. */
export async function refreshShareLink(db: Db, by: User, id: string, input: { seen: string }, via: Via, now: Date = new Date()): Promise<Refused | { postId: string }> {
  if (by.kind === "agent" || via === "tool") return { error: SHARE_REFUSE.person };
  const found = await linkOf(db, by, id);
  if (!found) return { error: SHARE_REFUSE.notFound };
  if (!mayShare(by, found.post)) return { error: SHARE_REFUSE.who };
  const shown = snapshotOf(found.post);
  if (!shown.accounts.length) return { error: SHARE_REFUSE.nothing };
  if (input.seen !== shown.print) return { error: SHARE_REFUSE.stale };
  return db.transaction(async (tx) => {
    const [done] = await tx
      .update(postShareLinks)
      .set({ shown, releasedBy: by.id, releasedAt: now })
      .where(and(eq(postShareLinks.id, id), eq(postShareLinks.state, "live"), gt(postShareLinks.endsAt, now)))
      .returning({ id: postShareLinks.id });
    if (!done) return { error: SHARE_REFUSE.notLive };
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.share_refreshed", targetType: "post", targetId: found.post.id });
    return { postId: found.post.id };
  });
}

/** Never held, by screen or tool. What the reader was shown is dropped with it. */
export async function revokeShareLink(db: Db, by: User, id: string, input: { reason?: unknown } = {}, now: Date = new Date()): Promise<Refused | { postId: string }> {
  const found = await linkOf(db, by, id);
  if (!found) return { error: SHARE_REFUSE.notFound };
  if (!mayStop(by, found.post) && found.link.createdBy !== by.id) return { error: SHARE_REFUSE.who };
  const reason = typeof input.reason === "string" ? input.reason.trim().slice(0, SHARE_LIMITS.reason) : "";
  await turnOffLink(db, by, found.link, found.post, reason, now);
  return { postId: found.post.id };
}

/** For whoever was already found allowed to. */
export async function turnOffLink(db: Db, by: Stopper, link: ShareLinkRow, post: { id: string; name: string }, reason = "", now: Date = new Date()): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [done] = await tx
      .update(postShareLinks)
      .set({ state: "revoked", shown: null, revokedBy: by?.id ?? null, revokedAt: now, reason: reason || null })
      .where(and(eq(postShareLinks.id, link.id), ne(postShareLinks.state, "revoked")))
      .returning({ id: postShareLinks.id });
    if (!done) return false;
    const turnedDown = link.state === "waiting";
    await writeAudit(tx, { actor: actorOf(by), action: "post.share_revoked", targetType: "post", targetId: post.id, meta: { waiting: turnedDown } });
    if (turnedDown)
      await tellPerson(tx, link.createdBy, { topic: "answers", tone: "neutral", title: `The link for "${post.name}" was turned down`, body: reason || null, href: `/posts/${post.id}#share` }, by?.id);
    return true;
  });
}

/** A wrong, ended or revoked token reads the same. */
export async function openShareLink(dbx: DbOrTx, token: string, now: Date = new Date()): Promise<{ link: ShareLinkRow; shown: SharedPost } | null> {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) return null;
  const [link] = await dbx
    .select()
    .from(postShareLinks)
    .where(and(eq(postShareLinks.tokenDigest, linkTokenDigest(token)), eq(postShareLinks.state, "live"), gt(postShareLinks.endsAt, now)))
    .limit(1);
  return link?.shown ? { link, shown: link.shown } : null;
}

export const SHARE_PUBLIC = {
  view: { max: 60, windowMs: 60_000 },
  media: { max: 600, windowMs: 60_000 },
  comment: { max: 5, windowMs: 60_000 },
  commentLink: { max: 30, windowMs: 3_600_000 },
} as const;

const addressKey = (ip: string | null) => visitorKeys(ip)[0]!.key;
/** Per minute. */
export const previewMayView = (ip: string | null): boolean => rateLimitInfo("growth-post-preview-view", addressKey(ip), SHARE_PUBLIC.view).ok;
export const previewMayFetch = (ip: string | null): boolean => rateLimitInfo("growth-post-preview-media", addressKey(ip), SHARE_PUBLIC.media).ok;

/** Without control characters; a new line stays in a comment. */
const clean = (raw: unknown): string =>
  typeof raw === "string" ? raw.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b\u202a-\u202e\u2066-\u2069]/g, "").trim() : "";

export type CommentResult = "added" | "name" | "longName" | "words" | "long" | "fast" | "full" | "dead";

/** With the print of what they were shown. Nothing here changes the post. */
export async function addOutsideComment(db: Db, token: string, input: { name: unknown; words: unknown; seen?: unknown }, ip: string | null, now: Date = new Date()): Promise<CommentResult> {
  // The address's limit first, so guessing at tokens is limited too.
  if (!rateLimitInfo("growth-post-preview-comment", addressKey(ip), SHARE_PUBLIC.comment).ok) return "fast";
  const opened = await openShareLink(db, token, now);
  if (!opened) return "dead";
  const { link, shown } = opened;
  const name = clean(input.name).replace(/\s+/g, " ");
  if (!name) return "name";
  if (name.length > SHARE_LIMITS.name) return "longName";
  const words = clean(input.words);
  if (!words) return "words";
  if (words.length > SHARE_LIMITS.words) return "long";
  if (!rateLimitInfo("growth-post-preview-comment-link", link.id, SHARE_PUBLIC.commentLink).ok) return "fast";
  const seen = typeof input.seen === "string" && /^[0-9a-f]{32}$/.test(input.seen) ? input.seen : shown.print;
  return db.transaction(async (tx): Promise<CommentResult> => {
    // Read again, locked: a link turned off a moment ago takes nothing.
    const [on] = await tx.select({ id: postShareLinks.id }).from(postShareLinks).where(and(eq(postShareLinks.id, link.id), eq(postShareLinks.state, "live"), gt(postShareLinks.endsAt, now))).for("update");
    if (!on) return "dead";
    const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(postNotes).where(eq(postNotes.shareLinkId, link.id));
    if (n >= SHARE_LIMITS.commentsPerLink) return "full";
    await tx.insert(postNotes).values({ id: newId("pnt"), postId: link.postId, kind: "outside", words, outsideName: name, shareLinkId: link.id, aboutPrint: seen, createdAt: now });
    await writeAudit(tx, { actor: { type: "system" }, action: "post.outside_comment", targetType: "post", targetId: link.postId });
    const [post] = await tx.select({ name: posts.name, createdBy: posts.createdBy }).from(posts).where(eq(posts.id, link.postId));
    // For one an assistant asked for, the person who made it public.
    await tellPerson(tx, (link.byAgent ? link.releasedBy : link.createdBy) ?? post?.createdBy, {
      topic: "mentions",
      tone: "accent",
      title: `${name} (outside) commented on "${post?.name || "a post"}"`,
      body: words.length > 140 ? `${words.slice(0, 139)}…` : words,
      href: `/posts/${link.postId}#notes`,
      groupKey: `post-outside:${link.postId}`,
    });
    return "added";
  });
}

export const commentRefusal = (result: Exclude<CommentResult, "added">): string => COMMENT_REFUSE[result];

export async function resolveOutsideNote(db: Db, by: User, noteId: string, resolved: boolean, now: Date = new Date()): Promise<Refused | { postId: string }> {
  const [note] = await db.select().from(postNotes).where(and(eq(postNotes.id, noteId), eq(postNotes.kind, "outside"))).limit(1);
  const post = note ? await getPost(db, by, note.postId) : null;
  if (!note || !post) return { error: SHARE_REFUSE.notFound };
  if (!mayStop(by, post)) return { error: SHARE_REFUSE.who };
  await db.transaction(async (tx) => {
    await tx.update(postNotes).set({ resolvedAt: resolved ? now : null, resolvedBy: resolved ? by.id : null }).where(eq(postNotes.id, noteId));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: resolved ? "post.comment_resolved" : "post.comment_reopened", targetType: "post", targetId: note.postId });
  });
  return { postId: note.postId };
}

export async function waitingShareLinks(dbx: DbOrTx) {
  return dbx
    .select({ l: postShareLinks, postName: posts.name, ownerId: posts.ownerId, askerName: users.name, askerKind: users.kind })
    .from(postShareLinks)
    .innerJoin(posts, eq(posts.id, postShareLinks.postId))
    .leftJoin(users, eq(users.id, postShareLinks.createdBy))
    .where(eq(postShareLinks.state, "waiting"))
    .orderBy(asc(postShareLinks.createdAt), asc(postShareLinks.id))
    .limit(100);
}

/**
 * A link past its end keeps nothing it showed, and 90 days later its row goes. Its comments stay on the post as
 * notes.
 */
export async function sweepShareLinks(db: Db, now: Date = new Date()): Promise<number> {
  await db.update(postShareLinks).set({ shown: null }).where(and(isNotNull(postShareLinks.shown), lt(postShareLinks.endsAt, now)));
  const before = new Date(now.getTime() - KEEP_DAYS * DAY);
  const gone = await db
    .delete(postShareLinks)
    .where(
      inArray(
        postShareLinks.id,
        db
          .select({ id: postShareLinks.id })
          .from(postShareLinks)
          .where(or(lt(postShareLinks.endsAt, before), lt(postShareLinks.revokedAt, before), and(eq(postShareLinks.state, "waiting"), isNull(postShareLinks.endsAt), lt(postShareLinks.createdAt, before)))),
      ),
    )
    .returning({ id: postShareLinks.id });
  return gone.length;
}
