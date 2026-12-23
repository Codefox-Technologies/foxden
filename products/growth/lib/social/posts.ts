import { and, asc, desc, eq, gte, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { createHash } from "node:crypto";
import { alias } from "drizzle-orm/pg-core";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { clampLimit } from "@codefox/shared/list/params.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { firstComments, images, socialDocuments, postRepeats, postAttempts, posts, postSeries, postTargets, socialAccounts, users, videos } from "@/lib/db/schema";
import type { NetworkOptions, PostDocument, PostLink, PostTemplateContent, PostVideo, SocialPostMadeFrom, PostMedia, PostPart, PostState, SocialNetworkId } from "@/lib/db/schema/social";
import { threadOf } from "./thread";
import { X_REPLIES } from "./networks/x";
import { TIKTOK_PRIVACY, videoGap, YOUTUBE_PRIVACY, type TikTokPrivacy } from "./video-limits";
import { getVideos, type VideoView } from "./videos";
import { documentRow, viewOfDocument, type DocumentView } from "./documents";
import { DOCUMENT_REFUSE, DOCUMENT_TITLE_MAX } from "./document-limits";
import { HEAD } from "@/lib/brand/head";
import { imagePath } from "@/lib/design/images";
import { newId } from "@/lib/ids";
import { deleteObject, getObject, putObject } from "@/lib/storage";
import { accountViews, type AccountView } from "./accounts";
import { BACK_TO_DRAFT_ROW, closeLinesForDraft } from "./back-to-draft";
import { CARD_FAILED, CARD_LIMITS, fetchLinkCard } from "./card";
import { isSocialError } from "./errors";
import { NETWORKS } from "./networks";
import { randomKey, reencodeFor } from "./pictures";
import { NETWORK_IDS, type NetworkId, type RenditionImage } from "./networks/types";
import { cannotPostThere, serviceOfAccount } from "./services";
import { renderTarget, type DraftForRender, type Finding, type Rendered } from "./render";
import { readSeriesDay, readSeriesName, seriesFor, SERIES_REFUSE } from "./series";
import { signaturesOf } from "./signatures";
import { BACK_TO_DRAFT_SAID, byHandCopy, INSTANT_WITH_OFFSET, POST_LIMITS, POST_NOT_KNOWN_COPY, POST_REFUSE, POST_STATE_COPY, TIME_HOW, UNTITLED_POST } from "./words";
import { aiPictureAdvice } from "@/lib/studio/words";
import { waitingWords } from "@/lib/outward/words";

/**
 * A post goes as the company or as one person, never both; its accounts must be of that voice. Every change to what
 * goes out or where bumps `version`; a draft's planned time does not. A change to a post that waits or is scheduled
 * takes it back to draft; a post with anything published is never changed again: its words are what went out.
 */

export type PostRow = typeof posts.$inferSelect;
export type Voice = "company" | "me";
export type Via = "screen" | "tool";

export interface PostInput {
  name?: unknown;
  text?: unknown;
  versions?: unknown;
  link?: unknown;
  media?: unknown;
  thread?: unknown;
  accountIds?: unknown;
  publishAt?: unknown;
  /** Made if new; empty for none. */
  series?: unknown;
  seriesDay?: unknown;
  /** Account ids. */
  signatureOff?: unknown;
  /** Empty clears it; an empty version for a network: none there. */
  firstComment?: unknown;
  firstCommentVersions?: unknown;
  /** Empty clears it. */
  title?: unknown;
  /** Account ids. */
  byHand?: unknown;
  /** The library video's id, or null for none. A post carries pictures or one video. */
  video?: unknown;
  /** Never beside pictures or a video. */
  document?: unknown;
  /** Each network is replaced whole. */
  networkOptions?: unknown;
}

/** Undefined when not given, null for none, refused when it is not a whole library video. */
async function readVideo(dbx: DbOrTx, raw: unknown): Promise<Refused | PostVideo | null | undefined> {
  if (raw === undefined) return undefined;
  if (raw === null || raw === "") return null;
  const id = typeof raw === "string" ? raw.trim() : typeof raw === "object" && raw && typeof (raw as { video_id?: unknown }).video_id === "string" ? (raw as { video_id: string }).video_id : "";
  const [row] = id ? await dbx.select({ id: videos.id, state: videos.state }).from(videos).where(eq(videos.id, id)).limit(1) : [];
  if (!row || row.state !== "ready") return { error: POST_REFUSE.video };
  return { video_id: row.id };
}

/** Undefined when not given, null for none. */
async function readDocument(dbx: DbOrTx, raw: unknown): Promise<Refused | PostDocument | null | undefined> {
  if (raw === undefined) return undefined;
  if (raw === null || raw === "") return null;
  const row = typeof raw === "string" ? await documentRow(dbx, raw.trim()) : null;
  return row ? { document_id: row.id } : { error: DOCUMENT_REFUSE.notFound };
}

function readOptions(raw: unknown, had: NetworkOptions): Refused | NetworkOptions | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) return { error: OPTIONS_HOW };
  const out: NetworkOptions = { ...had };
  const o = raw as Record<string, Record<string, unknown> | null | undefined>;
  const one = <T extends string>(v: unknown, allowed: readonly T[]): T | undefined | false => (v === undefined || v === null ? undefined : allowed.includes(v as T) ? (v as T) : false);
  for (const [network, value] of Object.entries(o)) {
    if (value === null) {
      delete out[network as keyof NetworkOptions];
      continue;
    }
    if (typeof value !== "object") return { error: OPTIONS_HOW };
    if (network === "linkedin") {
      const title = value.document_title;
      if (title !== undefined && typeof title !== "string") return { error: OPTIONS_HOW };
      const clean = (title ?? "").replace(/\s+/g, " ").trim();
      if (clean.length > DOCUMENT_TITLE_MAX) return { error: DOCUMENT_REFUSE.titleLong };
      out.linkedin = clean ? { document_title: clean } : {};
    } else if (network === "instagram") {
      const as = one(value.as, ["reel", "story"] as const);
      if (as === false || (value.in_feed !== undefined && typeof value.in_feed !== "boolean")) return { error: OPTIONS_HOW };
      out.instagram = { ...(as ? { as } : {}), ...(typeof value.in_feed === "boolean" ? { in_feed: value.in_feed } : {}) };
    } else if (network === "facebook") {
      const as = one(value.as, ["post", "reel", "story"] as const);
      if (as === false) return { error: OPTIONS_HOW };
      out.facebook = as ? { as } : {};
    } else if (network === "youtube") {
      const privacy = one(value.privacy, YOUTUBE_PRIVACY);
      if (privacy === false) return { error: OPTIONS_HOW };
      out.youtube = privacy ? { privacy } : {};
    } else if (network === "tiktok") {
      const privacy = one(value.privacy, Object.keys(TIKTOK_PRIVACY) as TikTokPrivacy[]);
      if (privacy === false) return { error: OPTIONS_HOW };
      out.tiktok = privacy ? { privacy } : {};
    } else if (network === "x") {
      const replies = one(value.replies, X_REPLIES);
      if (replies === false) return { error: OPTIONS_HOW };
      out.x = replies ? { replies } : {};
    } else return { error: OPTIONS_HOW };
  }
  return out;
}

const OPTIONS_HOW =
  "Give network_options as { linkedin: { document_title }, instagram: { as: reel | story, in_feed }, facebook: { as: post | reel | story }, youtube: { privacy: public | unlisted | private }, tiktok: { privacy: everyone | friends | followers | only_me }, x: { replies: everyone | following | mentioned | subscribers | verified } }.";

function readByHand(raw: unknown): Refused | string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.some((x) => typeof x !== "string")) return { error: "Give by_hand as a list of account ids." };
  return [...new Set(raw as string[])].sort();
}

/** Reddit's 300; each network's own is checked in the composer. */
export const TITLE_MAX = 300;

/** The title as given: undefined when not given. */
function readTitle(raw: unknown): Refused | string | undefined {
  if (raw === undefined) return undefined;
  const title = (typeof raw === "string" ? raw : "").replace(/\s+/g, " ").trim();
  return title.length > TITLE_MAX ? { error: POST_REFUSE.long("the title", TITLE_MAX) } : title;
}

type FirstComment = { text: string; versions?: Partial<Record<NetworkId, { text: string }>> } | null;

/** Null when it says nothing anywhere. */
function readFirstComment(input: PostInput, had: FirstComment): Refused | FirstComment | undefined {
  if (input.firstComment === undefined && input.firstCommentVersions === undefined) return undefined;
  const text = input.firstComment === undefined ? (had?.text ?? "") : str(input.firstComment).trim();
  if (text.length > POST_LIMITS.text) return { error: POST_REFUSE.long("the first comment", POST_LIMITS.text) };
  let versions = had?.versions ?? {};
  if (input.firstCommentVersions !== undefined) {
    const v = readVersions(input.firstCommentVersions);
    if ("error" in v) return v as Refused;
    versions = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, { text: x!.text.trim() }]));
  }
  return text || Object.values(versions).some((x) => x?.text) ? { text, ...(Object.keys(versions).length ? { versions } : {}) } : Object.keys(versions).length ? { text: "", versions } : null;
}

function readSignatureOff(raw: unknown): Refused | string[] {
  if (!Array.isArray(raw) || raw.some((x) => typeof x !== "string")) return { error: "Give leave_out_signature as a list of account ids." };
  return [...new Set(raw as string[])].sort();
}

/** Undefined: not given. */
function readSeries(input: PostInput): Refused | { name: string | null | undefined; day: number | null | undefined } {
  const name = readSeriesName(input.series);
  if (name && typeof name === "object") return name;
  const day = readSeriesDay(input.seriesDay);
  if (day && typeof day === "object") return day;
  if (day !== undefined && name === null) return { error: SERIES_REFUSE.dayWithout };
  return { name, day };
}

const MAX_AHEAD_MS = 366 * 86_400_000;
const LINK_RATE = { max: 10, windowMs: 60_000 };

export function nameOf(text: string): string {
  const words = text.replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
  if (!words) return UNTITLED_POST;
  if (words.length <= 60) return words;
  const cut = words.slice(0, 60);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 40)).trim()}…`;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

function readVersions(raw: unknown): Refused | Partial<Record<NetworkId, { text: string }>> {
  if (raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) return { error: "Give versions as { network: text }." };
  const out: Partial<Record<NetworkId, { text: string }>> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!(NETWORK_IDS as string[]).includes(k)) return { error: `${k} is not a network: ${NETWORK_IDS.join(", ")}.` };
    const text = typeof v === "string" ? v : v && typeof v === "object" && typeof (v as { text?: unknown }).text === "string" ? (v as { text: string }).text : null;
    if (text === null) continue;
    if (text.length > POST_LIMITS.text) return { error: POST_REFUSE.long("a version", POST_LIMITS.text) };
    out[k as NetworkId] = { text };
  }
  return out;
}

function readMedia(raw: unknown): Refused | PostMedia[] {
  if (!Array.isArray(raw)) return { error: "Give pictures as a list of { image_id, alt }." };
  if (raw.length > POST_LIMITS.media) return { error: `A post takes at most ${POST_LIMITS.media} pictures.` };
  const out: PostMedia[] = [];
  for (const m of raw) {
    const image_id = str((m as { image_id?: unknown; imageId?: unknown })?.image_id ?? (m as { imageId?: unknown })?.imageId).trim();
    const alt = str((m as { alt?: unknown })?.alt).trim();
    if (!image_id) return { error: POST_REFUSE.picture };
    if (alt.length > POST_LIMITS.alt) return { error: POST_REFUSE.long("alt text", POST_LIMITS.alt) };
    out.push({ image_id, alt });
  }
  return out;
}

/** A part with nothing in it is kept: "Before it goes" says to fill or remove it. */
function readThread(raw: unknown): Refused | PostPart[] {
  if (raw === null) return [];
  if (!Array.isArray(raw)) return { error: "Give thread as a list of { text, images: [{ image_id, alt }] }, the parts after the first." };
  if (raw.length >= POST_LIMITS.parts) return { error: `A thread is at most ${POST_LIMITS.parts} parts.` };
  const out: PostPart[] = [];
  for (const part of raw) {
    const o = (part && typeof part === "object" ? part : {}) as { text?: unknown; media?: unknown; images?: unknown };
    const text = str(o.text);
    if (text.length > POST_LIMITS.text) return { error: POST_REFUSE.long("a part", POST_LIMITS.text) };
    const media = readMedia(o.media ?? o.images ?? []);
    if ("error" in media) return media;
    out.push({ text, media });
  }
  return out;
}

async function picturesThere(dbx: DbOrTx, media: readonly PostMedia[]): Promise<boolean> {
  const ids = [...new Set(media.map((m) => m.image_id))];
  return !ids.length || (await dbx.select({ id: images.id }).from(images).where(inArray(images.id, ids))).length === ids.length;
}

function readTime(raw: unknown, now: Date): Refused | Date | null {
  if (raw === null || raw === "") return null;
  const at = raw instanceof Date ? raw : typeof raw === "string" && INSTANT_WITH_OFFSET.test(raw.trim()) ? new Date(raw.trim()) : null;
  if (!at || Number.isNaN(at.getTime())) return { error: TIME_HOW };
  if (at.getTime() < now.getTime()) return { error: POST_REFUSE.timePassed };
  if (at.getTime() - now.getTime() > MAX_AHEAD_MS) return { error: POST_REFUSE.tooFar };
  return at;
}

/** Refused when one is unknown, disconnected or of the other voice. */
async function readAccounts(dbx: DbOrTx, raw: unknown, ownerId: string | null): Promise<Refused | string[]> {
  if (!Array.isArray(raw)) return { error: "Give account_ids as a list." };
  const ids = [...new Set(raw.map(String))];
  if (ids.length > POST_LIMITS.accounts) return { error: `A post goes to at most ${POST_LIMITS.accounts} accounts.` };
  if (!ids.length) return [];
  const rows = await dbx.select({ id: socialAccounts.id, ownerId: socialAccounts.ownerId, state: socialAccounts.state }).from(socialAccounts).where(inArray(socialAccounts.id, ids));
  if (rows.length !== ids.length || rows.some((r) => r.state === "disconnected")) return { error: POST_REFUSE.accountUnknown };
  if (rows.some((r) => r.ownerId !== ownerId)) return { error: POST_REFUSE.accountsWhose };
  return ids;
}

/** The card is read once from its page (rate limited per person), or the link alone when it cannot be. */
async function readLink(raw: unknown, by: User, before: PostLink | null): Promise<Refused | PostLink | null> {
  if (raw === null || raw === "") return null;
  const url = str(raw).trim();
  // Unchanged, it is never read again: a short link of this Growth's own (which may be http on a development address)
  // as it is, any other only while it is still an https address.
  if (before?.url === url && (before.short || /^https:\/\//i.test(url))) return before;
  if (!/^https:\/\/[^\s]+$/i.test(url) || url.length > POST_LIMITS.link) return { error: POST_REFUSE.link };
  try {
    new URL(url);
  } catch {
    return { error: POST_REFUSE.link };
  }
  if (!rateLimitInfo("social-card", by.id, LINK_RATE).ok) return { error: POST_REFUSE.linkSoon };
  try {
    const card = await fetchLinkCard(url);
    return { url, title: card.title, description: card.description, card_image: card.image, fetched_at: new Date().toISOString(), fetch: "ok" };
  } catch (err) {
    if (!isSocialError(err)) throw err;
    return { url, title: "", description: "", card_image: null, fetched_at: new Date().toISOString(), fetch: "failed" };
  }
}

/** The picture can only be removed. */
function editCard(link: PostLink | null, raw: unknown): PostLink | null {
  if (!link || !raw || typeof raw !== "object") return link;
  const c = raw as { title?: unknown; description?: unknown; image?: unknown };
  return {
    ...link,
    ...(typeof c.title === "string" ? { title: c.title.trim().slice(0, 300) } : {}),
    ...(typeof c.description === "string" ? { description: c.description.trim().slice(0, 1000) } : {}),
    ...(c.image === null || c.image === false ? { card_image: null } : {}),
  };
}

/** An agent only as the company. */
export async function createPost(
  db: Db,
  by: User,
  input: PostInput & {
    whose?: unknown;
    card?: unknown;
    madeFrom?: SocialPostMadeFrom;
    link_kept?: PostLink;
    /** Growth's own callers only, never a tool's or a form's input: the name was made from the post's words. */
    nameMade?: boolean;
  },
  now: Date = new Date(),
): Promise<Refused | PostRow> {
  const whose: Voice = input.whose === "me" || input.whose === "own" ? "me" : "company";
  if (whose === "me" && by.kind === "agent") return { error: POST_REFUSE.agentOwn };
  const ownerId = whose === "me" ? by.id : null;
  const text = str(input.text);
  if (text.length > POST_LIMITS.text) return { error: POST_REFUSE.long("the text", POST_LIMITS.text) };
  const name = str(input.name).trim();
  if (name.length > POST_LIMITS.name) return { error: POST_REFUSE.long("the name", POST_LIMITS.name) };
  const versions = input.versions === undefined ? {} : readVersions(input.versions);
  if ("error" in versions) return versions as Refused;
  const media = input.media === undefined ? [] : readMedia(input.media);
  if ("error" in media) return media;
  const thread = input.thread === undefined ? [] : readThread(input.thread);
  if ("error" in thread) return thread;
  const accountIds = input.accountIds === undefined ? [] : await readAccounts(db, input.accountIds, ownerId);
  if ("error" in accountIds) return accountIds;
  const publishAt = input.publishAt === undefined ? null : readTime(input.publishAt, now);
  if (publishAt && "error" in publishAt) return publishAt;
  if (!(await picturesThere(db, [...media, ...thread.flatMap((x) => x.media)]))) return { error: POST_REFUSE.picture };
  // A link an import or a feed already read is never fetched again.
  const link = input.link_kept ?? (input.link === undefined ? null : await readLink(input.link, by, null));
  if (link && "error" in link) return link;
  const series = readSeries(input);
  if ("error" in series) return series;
  if (series.day !== undefined && !series.name) return { error: SERIES_REFUSE.dayWithout };
  const signatureOff = input.signatureOff === undefined ? [] : readSignatureOff(input.signatureOff);
  if ("error" in signatureOff) return signatureOff;
  const firstComment = readFirstComment(input, null);
  if (firstComment && "error" in firstComment) return firstComment;
  const title = readTitle(input.title);
  if (title && typeof title === "object") return title;
  const asked = readByHand(input.byHand);
  if (asked && "error" in asked) return asked;
  const byHand = await byHandOf(db, asked ?? [], accountIds);
  const video = await readVideo(db, input.video);
  if (video && "error" in video) return video;
  if (video && media.length) return { error: POST_REFUSE.pictureOrVideo };
  const document = await readDocument(db, input.document);
  if (document && "error" in document) return document;
  if (document && (video || media.length)) return { error: DOCUMENT_REFUSE.alone };
  const networkOptions = readOptions(input.networkOptions, {});
  if (networkOptions && "error" in networkOptions) return networkOptions;
  return db.transaction(async (tx) => {
    const seriesId = series.name ? await seriesFor(tx, by, series.name, series.day, now) : null;
    const [row] = await tx
      .insert(posts)
      .values({
        id: newId("pst"),
        seriesId,
        name: name || nameOf(text),
        nameMade: !name || name === nameOf(text) || input.nameMade === true,
        ownerId,
        text,
        title: title ?? "",
        byHand,
        versions,
        link: editCard(link, input.card),
        media,
        thread,
        video: video ?? null,
        document: document ?? null,
        networkOptions: networkOptions ?? {},
        accountIds,
        publishAt,
        signatureOff,
        firstComment: firstComment ?? null,
        madeFrom: input.madeFrom ?? null,
        createdBy: by.id,
        updatedBy: by.id,
        preparedByAgent: by.kind === "agent",
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.created", targetType: "post", targetId: row!.id, meta: { whose: whose === "me" ? "own" : "company" } });
    return row!;
  });
}

export interface OwnCard {
  url: string;
  title: string;
  description: string;
  /** `images/<name>`, or null for a card without one. */
  imageObjectKey: string | null;
}

/**
 * For a link to a page Growth itself serves: its card is set from what Growth knows, so none of the person's card
 * reads is spent. Takes a transaction, so the caller's own entry stands or falls with it.
 */
export async function createPostWithOwnCard(
  db: DbOrTx,
  by: User,
  input: {
    name: string;
    text: string;
    link: OwnCard;
    publishAt?: Date | null;
    accountIds?: readonly string[];
    from: "blog_post";
    /** Each network's own words. */
    versions?: Partial<Record<SocialNetworkId, { text: string }>>;
    /** Kept once per source (`posts_made_from_key`). */
    madeFrom?: SocialPostMadeFrom;
    /** Not typed by a person. */
    nameMade?: boolean;
  },
  now: Date = new Date(),
): Promise<Refused | PostRow> {
  const text = input.text;
  if (text.length > POST_LIMITS.text) return { error: POST_REFUSE.long("the text", POST_LIMITS.text) };
  const name = input.name.trim();
  if (name.length > POST_LIMITS.name) return { error: POST_REFUSE.long("the name", POST_LIMITS.name) };
  const accountIds = await readAccounts(db, input.accountIds ?? [], null);
  if ("error" in accountIds) return accountIds;
  const publishAt = input.publishAt === undefined ? null : readTime(input.publishAt, now);
  if (publishAt && "error" in publishAt) return publishAt;
  // https on a real box; a preview on a plain http address shares its own too.
  const url = input.link.url;
  if (!/^https?:\/\/[^\s]+$/i.test(url) || url.length > POST_LIMITS.link || !URL.canParse(url)) return { error: POST_REFUSE.link };
  let picture: Buffer | null = null;
  if (input.link.imageObjectKey) {
    try {
      picture = (await reencodeFor(await getObject(input.link.imageObjectKey), { maxBytes: CARD_LIMITS.thumbBytes, maxWidth: CARD_LIMITS.thumbWidth })).data;
    } catch {
      // The card goes without one, as a fetched card's would.
      picture = null;
    }
  }
  const cardImage = picture ? randomKey("cards") : null;
  if (cardImage && picture) await putObject(cardImage, picture);
  const link: PostLink = { url, title: input.link.title.trim().slice(0, 300), description: input.link.description.trim().slice(0, 1000), card_image: cardImage, fetched_at: now.toISOString(), fetch: "ok" };
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(posts)
        .values({ id: newId("pst"), name: name || nameOf(text), nameMade: !name || name === nameOf(text) || input.nameMade === true, ownerId: null, text, versions: input.versions ?? {}, link, accountIds, publishAt, madeFrom: input.madeFrom ?? null, createdBy: by.id, updatedBy: by.id, preparedByAgent: by.kind === "agent", createdAt: now, updatedAt: now })
        .returning();
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.created", targetType: "post", targetId: row!.id, meta: { whose: "company", from: input.from } });
      return row!;
    });
  } catch (err) {
    if (cardImage) await deleteObject(cardImage).catch(() => {});
    throw err;
  }
}

export async function postRow(dbx: DbOrTx, id: string): Promise<PostRow | null> {
  const [row] = await dbx.select().from(posts).where(eq(posts.id, id)).limit(1);
  return row ?? null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What a post's state answers a change: the refusal, or null when it may change. */
function changeRefusal(post: Pick<PostRow, "state">): string | null {
  if (post.state === "published" || post.state === "partly_published") return POST_REFUSE.published;
  if (post.state === "publishing") return POST_REFUSE.publishing;
  return null;
}

/**
 * A post that waits, is scheduled or did not go goes back to draft (`said` says so), with its targets that never
 * started and its frozen renditions gone. A screen's save carries the version it showed.
 */
export async function updatePost(db: Db, by: User, id: string, input: PostInput & { card?: unknown }, opts: { version?: number } = {}, now: Date = new Date()): Promise<Refused | { post: PostRow; said: string | null }> {
  const post = await postRow(db, id);
  if (!post) return { error: POST_REFUSE.notFound };
  const refused = changeRefusal(post);
  if (refused) return { error: refused };
  // A post that reached an account, or may have, is never changed in place.
  const went = await db.select({ state: postTargets.state }).from(postTargets).where(and(eq(postTargets.postId, id), or(inArray(postTargets.state, ["published", "unknown", "publishing"]), sql`jsonb_array_length(coalesce(${postTargets.stage}->'thread'->'sent', '[]'::jsonb)) > 0`))).limit(1);
  if (went.length) return { error: POST_REFUSE.published };
  if (opts.version !== undefined && opts.version !== post.version) return { error: "Someone changed this post a moment ago. Look at it again." };
  const set: Partial<typeof posts.$inferInsert> = {};
  if (input.text !== undefined) {
    const text = str(input.text);
    if (text.length > POST_LIMITS.text) return { error: POST_REFUSE.long("the text", POST_LIMITS.text) };
    set.text = text;
  }
  if (input.name !== undefined) {
    const name = str(input.name).trim();
    if (name.length > POST_LIMITS.name) return { error: POST_REFUSE.long("the name", POST_LIMITS.name) };
    set.name = name || nameOf(set.text ?? post.text);
    // A name that is just what the words would make stays a made one; the composer sends it back on every save, so the
    // same name coming back changes nothing.
    if (!name || name === nameOf(set.text ?? post.text)) set.nameMade = true;
    else if (name !== post.name) set.nameMade = false;
  } else if (set.text !== undefined && post.name === nameOf(post.text)) {
    set.name = nameOf(set.text);
    set.nameMade = true;
  }
  if (input.versions !== undefined) {
    const versions = readVersions(input.versions);
    if ("error" in versions) return versions as Refused;
    set.versions = versions;
  }
  if (input.media !== undefined) {
    const media = readMedia(input.media);
    if ("error" in media) return media;
    if (!(await picturesThere(db, media))) return { error: POST_REFUSE.picture };
    set.media = media;
  }
  if (input.thread !== undefined) {
    const thread = readThread(input.thread);
    if ("error" in thread) return thread;
    if (!(await picturesThere(db, thread.flatMap((x) => x.media)))) return { error: POST_REFUSE.picture };
    set.thread = thread;
  }
  if (input.accountIds !== undefined) {
    const ids = await readAccounts(db, input.accountIds, post.ownerId);
    if ("error" in ids) return ids;
    set.accountIds = ids;
  }
  if (input.link !== undefined) {
    const link = await readLink(input.link, by, post.link);
    if (link && "error" in link) return link;
    set.link = link;
  }
  if (input.card !== undefined) set.link = editCard(set.link === undefined ? post.link : set.link, input.card);
  if (input.signatureOff !== undefined) {
    const off = readSignatureOff(input.signatureOff);
    if ("error" in off) return off;
    set.signatureOff = off;
  }
  const firstComment = readFirstComment(input, post.firstComment ?? null);
  if (firstComment && "error" in firstComment) return firstComment;
  if (firstComment !== undefined) set.firstComment = firstComment;
  const title = readTitle(input.title);
  if (title && typeof title === "object") return title;
  if (title !== undefined) set.title = title;
  const byHand = readByHand(input.byHand);
  if (byHand && "error" in byHand) return byHand;
  if (byHand !== undefined || set.accountIds !== undefined) set.byHand = await byHandOf(db, byHand ?? post.byHand, set.accountIds ?? post.accountIds);
  const video = await readVideo(db, input.video);
  if (video && "error" in video) return video;
  if (video !== undefined) set.video = video;
  if ((set.video === undefined ? post.video : set.video) && (set.media ?? post.media).length) return { error: POST_REFUSE.pictureOrVideo };
  const document = await readDocument(db, input.document);
  if (document && "error" in document) return document;
  if (document !== undefined) set.document = document;
  if ((set.document === undefined ? post.document : set.document) && ((set.media ?? post.media).length || (set.video === undefined ? post.video : set.video))) return { error: DOCUMENT_REFUSE.alone };
  const options = readOptions(input.networkOptions, post.networkOptions ?? {});
  if (options && "error" in options) return options;
  if (options !== undefined) set.networkOptions = options;
  if (input.publishAt !== undefined) {
    if (post.state === "scheduled") return { error: POST_REFUSE.scheduledTime };
    if (post.state === "waiting") return { error: POST_REFUSE.waitingTime };
    const at = readTime(input.publishAt, now);
    if (at && "error" in at) return at;
    set.publishAt = at;
  }
  const series = readSeries(input);
  if ("error" in series) return series;
  if (series.day !== undefined && series.name === undefined && !post.seriesId) return { error: SERIES_REFUSE.dayWithout };
  const outward = (["text", "versions", "media", "thread", "accountIds", "link", "signatureOff", "firstComment", "title", "byHand", "video", "document", "networkOptions"] as const).some((k) => set[k] !== undefined && !same(set[k], post[k]));
  // Deleted with the post's card picture once nothing names it.
  const droppedCard = set.link !== undefined && post.link?.card_image && post.link.card_image !== set.link?.card_image ? post.link.card_image : null;
  const back = outward && (post.state === "waiting" || post.state === "scheduled" || post.state === "failed") ? (post.state as "waiting" | "scheduled" | "failed") : null;
  const done = await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(posts).where(eq(posts.id, id)).for("update").limit(1);
    if (!locked || locked.state !== post.state || locked.version !== post.version) return { error: "Someone changed this post a moment ago. Look at it again." };
    // Its series is not what goes out: choosing one keeps the post where it is.
    if (series.name !== undefined) set.seriesId = series.name ? await seriesFor(tx, by, series.name, series.day, now) : null;
    else if (series.day !== undefined && post.seriesId) await tx.update(postSeries).set({ weekday: series.day, updatedAt: now }).where(eq(postSeries.id, post.seriesId));
    if (back) await closeLinesForDraft(tx, id, by, now);
    const [row] = await tx
      .update(posts)
      .set({
        ...set,
        ...(outward ? { version: sql`${posts.version} + 1` } : {}),
        ...(back ? BACK_TO_DRAFT_ROW : {}),
        ...(by.kind === "agent" ? { preparedByAgent: true } : {}),
        updatedBy: by.id,
        updatedAt: now,
      })
      .where(eq(posts.id, id))
      .returning();
    return { post: row!, said: back ? BACK_TO_DRAFT_SAID[back] : null };
  });
  if ("post" in done && droppedCard) await deleteObject(droppedCard).catch(() => {});
  return done;
}

/** Its writer's or a manager's; a person's own post: its writer's or its owner's. */
export async function deletePost(db: Db, by: User, id: string): Promise<Refused | { id: string }> {
  const post = await postRow(db, id);
  if (!post) return { error: POST_REFUSE.notFound };
  const may = post.createdBy === by.id || (post.ownerId ? post.ownerId === by.id : canManage(by) && by.kind !== "agent");
  if (!may) return { error: POST_REFUSE.deleteWho };
  if (post.state !== "draft") return { error: POST_REFUSE.deleteDraft };
  await db.transaction(async (tx) => {
    await tx.delete(posts).where(and(eq(posts.id, id), eq(posts.state, "draft")));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.deleted", targetType: "post", targetId: id });
  });
  if (post.link?.card_image) await deleteObject(post.link.card_image).catch(() => {});
  return { id };
}

export function contentOf(post: PostRow): PostTemplateContent {
  return {
    text: post.text,
    title: post.title,
    versions: post.versions,
    firstComment: post.firstComment ?? null,
    networkOptions: post.networkOptions ?? {},
    // The card's picture is the original's: a copy keeps the link and reads its card again when it is changed.
    link: post.link ? { ...post.link, card_image: null } : null,
    media: post.media,
    thread: post.thread,
    video: post.video,
    document: post.document,
    byHand: post.byHand,
    signatureOff: post.signatureOff,
  };
}

export async function accountsForVoice(dbx: DbOrTx, accountIds: readonly string[], ownerId: string | null): Promise<{ kept: string[]; left: LeftOut[] }> {
  if (!accountIds.length) return { kept: [], left: [] };
  const rows = await dbx.select({ id: socialAccounts.id, ownerId: socialAccounts.ownerId, state: socialAccounts.state, handle: socialAccounts.handle, network: socialAccounts.network }).from(socialAccounts).where(inArray(socialAccounts.id, [...accountIds]));
  const kept: string[] = [];
  const left: LeftOut[] = [];
  for (const id of accountIds) {
    const a = rows.find((r) => r.id === id);
    const why = !a || a.state === "disconnected" ? "disconnected" : a.ownerId !== ownerId ? "not_yours" : null;
    if (why) left.push({ accountId: id, handle: a?.handle ?? "", network: a?.network ?? "other", why });
    else kept.push(id);
  }
  return { kept, left };
}

export interface LeftOut {
  accountId: string;
  handle: string;
  network: SocialNetworkId;
  why: "disconnected" | "not_yours";
}

/** A copy names the same one. */
export async function videoKept(dbx: DbOrTx, video: PostVideo | null): Promise<PostVideo | null> {
  if (!video) return null;
  const v = await readVideo(dbx, video.video_id);
  return v && !("error" in v) ? v : null;
}

/** Its accounts only where the copy is of the same voice. */
export async function duplicatePost(db: DbOrTx, by: User, id: string, opts: { whose?: unknown } = {}, now: Date = new Date()): Promise<Refused | PostRow> {
  const post = await postRow(db, id);
  if (!post) return { error: POST_REFUSE.notFound };
  const whose: Voice = opts.whose === "me" || opts.whose === "own" ? "me" : opts.whose === "company" ? "company" : post.ownerId ? (post.ownerId === by.id ? "me" : "company") : "company";
  if (whose === "me" && by.kind === "agent") return { error: POST_REFUSE.agentOwn };
  const ownerId = whose === "me" ? by.id : null;
  const { kept } = await accountsForVoice(db, post.accountIds, ownerId);
  const content = contentOf(post);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(posts)
      .values({
        ...content,
        id: newId("pst"),
        name: `${post.name} (copy)`.slice(0, POST_LIMITS.name),
        nameMade: post.nameMade,
        ownerId,
        byHand: post.byHand.filter((a) => kept.includes(a)),
        video: await videoKept(tx, post.video),
        // A duplicate has the signature on everywhere again.
        signatureOff: [],
        seriesId: post.seriesId,
        accountIds: kept,
        createdBy: by.id,
        updatedBy: by.id,
        preparedByAgent: by.kind === "agent",
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.duplicated", targetType: "post", targetId: row!.id, meta: { from: id } });
    return row!;
  });
}

export interface TargetView {
  accountId: string;
  network: SocialNetworkId;
  position: number;
  state: (typeof postTargets.$inferSelect)["state"];
  attempts: number;
  firstAttemptAt: Date | null;
  nextAttemptAt: Date | null;
  remoteId: string | null;
  remoteUrl: string | null;
  publishedAt: Date | null;
  failure: string | null;
  failureDetail: string | null;
  figures: Record<string, number> | null;
  figuresReadAt: Date | null;
  /** Null when no read is planned. */
  figuresNextAt: Date | null;
  figuresError: string | null;
  figuresErrorAt: Date | null;
  route: string | null;
  /** When a person marked it posted by hand (0541), or null. */
  markedAt: Date | null;
  /** A thread sent part by part. */
  parts?: { up: number; of: number; urls: string[] };
}

export interface EarlierLine {
  accountId: string;
  network: NetworkId;
  state: string;
  failure: string | null;
  failureDetail: string | null;
  firstAttemptAt: Date | null;
  closedAt: Date;
}

export interface PostView {
  id: string;
  earlier: EarlierLine[];
  name: string;
  /** Monday 1 to Sunday 7, or null. */
  series: { id: string; name: string; weekday: number | null } | null;
  text: string;
  title: string;
  /** Although Growth could post to them. */
  byHand: string[];
  versions: Partial<Record<NetworkId, { text: string }>>;
  link: PostLink | null;
  media: Array<RenditionImage & { name: string | null; /** Mastodon's advice reads it. */ madeByAi?: boolean }>;
  thread: Array<{ text: string; media: PostView["media"] }>;
  /** Social video: its one video, as the library has it now (its cover and alt text the video's own), or null. */
  video: VideoView | null;
  /** Its one PDF, or null. */
  document: DocumentView | null;
  /**
   * By image id: the covers its frozen renditions name, whatever the library's video has now, and its video's cover as
   * it is now.
   */
  covers: Record<string, string>;
  networkOptions: NetworkOptions;
  whose: "company" | "mine" | "someone";
  ownerId: string | null;
  ownerName: string | null;
  accounts: AccountView[];
  publishAt: Date | null;
  state: PostState;
  words: string;
  tone: string;
  handState: "due" | "overdue" | "posted" | null;
  version: number;
  createdBy: string | null;
  createdByName: string | null;
  updatedAt: Date;
  createdAt: Date;
  preparedByAgent: boolean;
  askedBy: string | null;
  askedByName: string | null;
  askedAt: Date | null;
  askedFor: Date | null;
  askNote: string | null;
  askedVersion: number | null;
  sentBackByName: string | null;
  sentBackAt: Date | null;
  sentBackReason: string | null;
  releasedByName: string | null;
  releasedAt: Date | null;
  approvedByName: string | null;
  finishedAt: Date | null;
  figuresAskedAt: Date | null;
  frozen: Record<string, unknown> | null;
  targets: TargetView[];
  /** Its time was given by Add to queue. */
  inQueue: boolean;
  /** By account id. */
  signatures: Record<string, string>;
  signatureOff: string[];
  firstComment: FirstComment;
  comments: Array<{ accountId: string; state: string; remoteUrl: string | null; sentAt: Date | null; failureDetail: string | null }>;
  madeFrom: SocialPostMadeFrom | null;
  repeat: { id: string; index: number; times: number; stopped: boolean } | null;
}

const owner = alias(users, "post_owner");
const creator = alias(users, "post_creator");
const asker = alias(users, "post_asker");
const backer = alias(users, "post_sent_back_by");
const releaser = alias(users, "post_released_by");
const approver = alias(users, "post_approved_by");
const select = (dbx: DbOrTx) =>
  dbx
    .select({ p: posts, ownerName: owner.name, createdByName: creator.name, askedByName: asker.name, sentBackByName: backer.name, releasedByName: releaser.name, approvedByName: approver.name })
    .from(posts)
    .leftJoin(owner, eq(owner.id, posts.ownerId))
    .leftJoin(creator, eq(creator.id, posts.createdBy))
    .leftJoin(asker, eq(asker.id, posts.askedBy))
    .leftJoin(backer, eq(backer.id, posts.sentBackBy))
    .leftJoin(releaser, eq(releaser.id, posts.releasedBy))
    .leftJoin(approver, eq(approver.id, posts.approvedBy));
type Selected = Awaited<ReturnType<ReturnType<typeof select>["limit"]>>[number];

export const decides = (viewer: User, post: Pick<PostRow, "ownerId">): boolean => viewer.kind !== "agent" && (post.ownerId ? post.ownerId === viewer.id : canManage(viewer));

async function viewsOf(dbx: DbOrTx, rows: Selected[], viewer: User): Promise<PostView[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.p.id);
  const accountIds = [...new Set(rows.flatMap((r) => r.p.accountIds))];
  const targetRows = await dbx.select().from(postTargets).where(inArray(postTargets.postId, ids)).orderBy(asc(postTargets.position));
  const earlierRows = await dbx.select().from(postAttempts).where(inArray(postAttempts.postId, ids)).orderBy(asc(postAttempts.closedAt));
  const allAccounts = [...new Set([...accountIds, ...targetRows.map((t) => t.accountId)])];
  const accountRows = allAccounts.length ? await dbx.select().from(socialAccounts).where(inArray(socialAccounts.id, allAccounts)) : [];
  const accounts = new Map((await accountViews(dbx, accountRows, viewer)).map((a) => [a.id, a]));
  const sigs = await signaturesOf(dbx, allAccounts);
  const commentRows = await dbx.select().from(firstComments).where(inArray(firstComments.postId, ids));
  const repeatIds = [...new Set(rows.map((r) => r.p.repeatId).filter((x): x is string => !!x))];
  const repeatSets = new Map(repeatIds.length ? (await dbx.select().from(postRepeats).where(inArray(postRepeats.id, repeatIds))).map((x) => [x.id, x]) : []);
  const imageIds = [...new Set(rows.flatMap((r) => [...r.p.media, ...r.p.thread.flatMap((x) => x.media)].map((m) => m.image_id)))];
  const pics = new Map(imageIds.length ? (await dbx.select().from(images).where(inArray(images.id, imageIds))).map((i) => [i.id, i]) : []);
  const vids = await getVideos(dbx, rows.map((r) => r.p.video?.video_id).filter((x): x is string => !!x));
  const docIds = rows.map((r) => r.p.document?.document_id).filter((x): x is string => !!x);
  const docs = new Map(docIds.length ? (await dbx.select().from(socialDocuments).where(inArray(socialDocuments.id, docIds))).map((d) => [d.id, viewOfDocument(d)]) : []);
  const frozenCovers = (p: PostRow) => Object.values((p.frozen ?? {}) as Record<string, { video?: { coverImageId?: string | null } | null } | null>).map((r) => r?.video?.coverImageId).filter((x): x is string => !!x);
  const coverIds = [...new Set(rows.flatMap((r) => frozenCovers(r.p)))];
  const coverPaths = new Map(coverIds.length ? (await dbx.select({ id: images.id, name: images.name }).from(images).where(inArray(images.id, coverIds))).map((i) => [i.id, imagePath(i.name)]) : []);
  const coversOf = (p: PostRow, now: VideoView | undefined): Record<string, string> => ({
    ...(now?.coverImageId && now.cover ? { [now.coverImageId]: now.cover } : {}),
    ...Object.fromEntries(frozenCovers(p).flatMap((id) => (coverPaths.has(id) ? [[id, coverPaths.get(id)!]] : []))),
  });
  const seriesIds = [...new Set(rows.map((r) => r.p.seriesId).filter((x): x is string => !!x))];
  const series = new Map(seriesIds.length ? (await dbx.select({ id: postSeries.id, name: postSeries.name, weekday: postSeries.weekday }).from(postSeries).where(inArray(postSeries.id, seriesIds))).map((x) => [x.id, x]) : []);
  const picture = (m: PostMedia) => {
    const img = pics.get(m.image_id);
    return { imageId: m.image_id, alt: m.alt, width: img?.width ?? 0, height: img?.height ?? 0, type: img?.mime ?? "image/jpeg", name: img?.name ?? null, madeByAi: img?.madeByAi ?? false };
  };
  return rows.map((r) => {
    const p = r.p;
    const targets = targetRows.filter((t) => t.postId === p.id);
    const hand = byHandCopy(p.state, targets.length ? targets.map((t) => ({ hand: t.route === "manual", state: t.state, marked: !!t.markedAt })) : p.accountIds.map((id) => ({ hand: p.byHand.includes(id) || accounts.get(id)?.route === "manual" })));
    const copy = hand ?? (p.state === "partly_published" && !targets.some((t) => t.state === "published") ? POST_NOT_KNOWN_COPY : POST_STATE_COPY[p.state]);
    return {
      id: p.id,
      name: p.name || UNTITLED_POST,
      series: p.seriesId ? (series.get(p.seriesId) ?? null) : null,
      text: p.text,
      title: p.title,
      byHand: p.byHand,
      versions: p.versions,
      link: p.link,
      media: p.media.map(picture),
      thread: p.thread.map((x) => ({ text: x.text, media: x.media.map(picture) })),
      video: p.video ? (vids.get(p.video.video_id) ?? null) : null,
      document: p.document ? (docs.get(p.document.document_id) ?? null) : null,
      covers: coversOf(p, p.video ? vids.get(p.video.video_id) : undefined),
      networkOptions: p.networkOptions ?? {},
      whose: p.ownerId === null ? "company" : p.ownerId === viewer.id ? "mine" : "someone",
      ownerId: p.ownerId,
      ownerName: r.ownerName,
      accounts: (targets.length ? targets.map((t) => t.accountId) : p.accountIds).map((id) => accounts.get(id)).filter((a): a is AccountView => !!a),
      earlier: earlierRows.filter((e) => e.postId === p.id).map((e) => ({ accountId: e.accountId, network: e.network, state: e.state, failure: e.failure, failureDetail: e.failureDetail, firstAttemptAt: e.firstAttemptAt, closedAt: e.closedAt })),
      publishAt: p.publishAt,
      state: p.state,
      words: p.state === "waiting" ? waitingWords(decides(viewer, p)) : copy.label,
      tone: copy.tone,
      handState: hand?.key ?? null,
      version: p.version,
      createdBy: p.createdBy,
      createdByName: r.createdByName,
      updatedAt: p.updatedAt,
      createdAt: p.createdAt,
      preparedByAgent: p.preparedByAgent,
      askedBy: p.askedBy,
      askedByName: r.askedByName,
      askedAt: p.askedAt,
      askedFor: p.askedFor,
      inQueue: p.inQueue,
      signatures: Object.fromEntries(allAccounts.filter((a) => sigs.has(a)).map((a) => [a, sigs.get(a)!])),
      signatureOff: p.signatureOff,
      firstComment: p.firstComment ?? null,
      madeFrom: p.madeFrom ?? null,
      repeat: p.repeatId && repeatSets.get(p.repeatId) ? { id: p.repeatId, index: p.repeatIndex ?? 0, times: repeatSets.get(p.repeatId)!.times, stopped: !!repeatSets.get(p.repeatId)!.stoppedAt } : null,
      comments: commentRows.filter((c) => c.postId === p.id).map((c) => ({ accountId: c.accountId, state: c.state, remoteUrl: c.remoteUrl, sentAt: c.sentAt, failureDetail: c.failureDetail })),
      askNote: p.askNote,
      askedVersion: p.askedVersion,
      sentBackByName: r.sentBackByName,
      sentBackAt: p.sentBackAt,
      sentBackReason: p.sentBackReason,
      releasedByName: r.releasedByName,
      releasedAt: p.releasedAt,
      approvedByName: r.approvedByName,
      finishedAt: p.finishedAt,
      figuresAskedAt: p.figuresAskedAt,
      frozen: p.frozen,
      targets: targets.map((t) => ({
        accountId: t.accountId,
        network: t.network,
        position: t.position,
        state: t.state,
        attempts: t.attempts,
        firstAttemptAt: t.firstAttemptAt,
        nextAttemptAt: t.nextAttemptAt,
        remoteId: t.remoteId,
        remoteUrl: t.remoteUrl,
        publishedAt: t.publishedAt,
        failure: t.failure,
        failureDetail: t.failureDetail,
        figures: t.figures,
        figuresReadAt: t.figuresReadAt,
        figuresNextAt: t.figuresNextAt,
        figuresError: t.figuresError,
        figuresErrorAt: t.figuresErrorAt,
        route: t.route,
        markedAt: t.markedAt,
        ...(t.stage.thread ? { parts: { up: threadOf(t.stage).sent.length, of: threadOf(t.stage).total, urls: threadOf(t.stage).sent.map((x) => x.url) } } : {}),
      })),
    };
  });
}

export async function getPost(dbx: DbOrTx, viewer: User, id: string): Promise<PostView | null> {
  const [row] = await select(dbx).where(eq(posts.id, id)).limit(1);
  return row ? (await viewsOf(dbx, [row], viewer))[0]! : null;
}

export async function getPosts(dbx: DbOrTx, viewer: User, ids: readonly string[]): Promise<PostView[]> {
  if (!ids.length) return [];
  return viewsOf(dbx, await select(dbx).where(inArray(posts.id, [...new Set(ids)])), viewer);
}

export interface PostFilter {
  states?: readonly PostState[];
  accountId?: string;
  whose?: "company" | "mine" | "everyone";
  from?: Date;
  to?: Date;
  after?: string | null;
  limit?: number;
  inQueue?: boolean;
}

const cursorOf = (p: { updatedAt: Date; id: string }) => Buffer.from(`${p.updatedAt.toISOString()}|${p.id}`).toString("base64url");
function readCursor(raw: string): { at: Date; id: string } | null {
  const [iso, id] = Buffer.from(raw, "base64url").toString("utf8").split("|");
  const at = iso ? new Date(iso) : null;
  return at && !Number.isNaN(at.getTime()) && id ? { at, id } : null;
}

export async function listPosts(dbx: DbOrTx, viewer: User, f: PostFilter = {}): Promise<{ rows: PostView[]; next: string | null; total: number }> {
  const limit = clampLimit(f.limit, { fallback: 50, max: 100 });
  const where: SQL[] = [];
  if (f.states?.length) where.push(inArray(posts.state, [...f.states]));
  if (f.whose === "company") where.push(isNull(posts.ownerId));
  if (f.whose === "mine") where.push(eq(posts.ownerId, viewer.id));
  if (f.accountId) where.push(or(sql`${f.accountId} = ANY(${posts.accountIds})`, sql`EXISTS (SELECT 1 FROM post_targets t WHERE t.post_id = ${posts.id} AND t.account_id = ${f.accountId})`)!);
  if (f.from) where.push(gte(posts.publishAt, f.from));
  if (f.to) where.push(lt(posts.publishAt, f.to));
  if (f.inQueue) where.push(and(eq(posts.inQueue, true), inArray(posts.state, ["scheduled", "waiting"]))!);
  const all = where.length ? and(...where) : undefined;
  const at = f.after ? readCursor(f.after) : null;
  if (at) where.push(or(lt(posts.updatedAt, at.at), and(eq(posts.updatedAt, at.at), lt(posts.id, at.id)))!);
  const rows = await select(dbx)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(posts.updatedAt), desc(posts.id))
    .limit(limit + 1);
  const [counted] = await dbx.select({ n: sql<number>`count(*)::int` }).from(posts).where(all);
  const page = rows.slice(0, limit);
  return { rows: await viewsOf(dbx, page, viewer), next: rows.length > limit ? cursorOf(page.at(-1)!.p) : null, total: counted?.n ?? 0 };
}

const renditionImage = (m: PostView["media"][number]) => ({ imageId: m.imageId, alt: m.alt, width: m.width, height: m.height, type: m.type });

export const draftOf = (p: Pick<PostView, "text" | "versions" | "link" | "media"> & Partial<Pick<PostView, "firstComment" | "title" | "video" | "document" | "networkOptions" | "thread">>): DraftForRender => ({
  firstComment: p.firstComment ?? null,
  text: p.text,
  title: p.title ?? "",
  versions: p.versions,
  link: p.link ? { url: p.link.url, title: p.link.title, description: p.link.description, image: p.link.card_image, fetch: p.link.fetch, short: !!p.link.short } : null,
  media: p.media.map(renditionImage),
  thread: (p.thread ?? []).map((x) => ({ text: x.text, images: x.media.map(renditionImage) })),
  langs: ["en"],
  video: draftVideoOf(p.video ?? null),
  document: p.document ?? null,
  options: p.networkOptions ?? {},
});

/** One not whole (or gone) is none. */
export const draftVideoOf = (v: Pick<VideoView, "id" | "state" | "bytes" | "durationMs" | "width" | "height" | "alt" | "coverImageId" | "coverAtMs" | "videoCodec" | "faststart" | "frameRate"> | null): DraftForRender["video"] =>
  v && v.state === "ready" && v.durationMs !== null && v.width && v.height
    ? { id: v.id, bytes: v.bytes, durationMs: v.durationMs, width: v.width, height: v.height, alt: v.alt, coverImageId: v.coverImageId, coverAtMs: v.coverAtMs, codec: v.videoCodec, faststart: v.faststart, frameRate: v.frameRate }
    : null;

/** Unless the post leaves it off there. */
export const signatureFor = (p: Pick<PostView, "signatures" | "signatureOff">, accountId: string): string | null => (p.signatureOff.includes(accountId) ? null : (p.signatures[accountId] ?? null));

/**
 * The post says so, the account is by hand only, or its service cannot post there today; the last is written into the
 * post when it is saved, so the line stays by hand until a person says otherwise. A video its route cannot carry is a
 * note, never a stop, and is not written into the post: without its video, the line goes through its route again.
 */
export const goesByHand = (p: Pick<PostView, "byHand"> & { video?: unknown }, account: Pick<AccountView, "id" | "route" | "service" | "network">): boolean =>
  account.route === "manual" || p.byHand.includes(account.id) || !!cannotPostThere(account) || !!videoByHand(p, account);

export const VIDEO_BY_HAND = (why: string) => `${why}: this line goes by hand. At its time its person downloads the video and posts it with the words.`;

/** Null when that is not why. */
export const videoByHand = (p: Pick<PostView, "byHand"> & { video?: unknown }, account: Pick<AccountView, "id" | "route" | "service" | "network">): string | null =>
  p.video && !p.byHand.includes(account.id) && !cannotPostThere(account) ? videoGap(account, NETWORKS[account.network].label, HEAD.name) : null;

async function cannotPostIds(dbx: DbOrTx, ids: readonly string[]): Promise<string[]> {
  if (!ids.length) return [];
  const rows = await dbx.select({ id: socialAccounts.id, network: socialAccounts.network, route: socialAccounts.route, config: socialAccounts.config }).from(socialAccounts).where(inArray(socialAccounts.id, [...ids]));
  return rows.filter((r) => r.route === "service" && cannotPostThere({ service: serviceOfAccount(r), network: r.network as NetworkId })).map((r) => r.id);
}

/** Those asked for, and those its accounts' services cannot post to today. */
async function byHandOf(dbx: DbOrTx, asked: readonly string[], accountIds: readonly string[]): Promise<string[]> {
  const forced = await cannotPostIds(dbx, accountIds);
  return accountIds.filter((id) => asked.includes(id) || forced.includes(id));
}

export interface CheckedTarget {
  account: AccountView;
  rendered: Rendered;
}

/** `stop` is the first sentence that stops it, or null. */
export function checkPost(post: PostView): { targets: CheckedTarget[]; general: Finding[]; stop: string | null } {
  const general: Finding[] = [];
  if (!post.accounts.length) general.push({ network: "bluesky", severity: "stop", code: "no_accounts", words: POST_REFUSE.noAccounts });
  // Advice, never a stop: servers' rules differ.
  const aiAdvice = post.accounts.some((a) => a.network === "mastodon") ? aiPictureAdvice([...post.media, ...post.thread.flatMap((x) => x.media)]) : null;
  if (aiAdvice) general.push({ network: "mastodon", severity: "advice", code: "ai_picture", words: aiAdvice });
  const targets = post.accounts.map((account) => {
    // By hand, nothing goes through the account's route, so neither its service's gaps nor its connection stop it.
    const hand = goesByHand(post, account);
    const rendered = renderTarget(draftOf(post), { network: account.network, handle: account.handle, limits: account.limits, signature: signatureFor(post, account.id), cannotComment: hand ? null : account.cannotComment, service: hand ? null : account.service, place: account.place, route: hand ? "manual" : account.route });
    if (hand) rendered.findings = rendered.findings.filter((f) => f.code !== "place_missing" && f.code !== "cannot_comment");
    // Said as a note: the line goes by hand.
    const videoGapWords = videoByHand(post, account);
    if (videoGapWords) rendered.findings.push({ network: account.network, severity: "advice", code: "video_by_hand", words: VIDEO_BY_HAND(videoGapWords) });
    if (!account.canPost && !hand) rendered.findings.unshift({ network: account.network, severity: "stop", code: "account", words: `${account.networkLabel}, ${account.handle}: ${account.sentence ?? account.words}` });
    return { account, rendered };
  });
  const first = general.find((f) => f.severity === "stop") ?? targets.flatMap((t) => t.rendered.findings).find((f) => f.severity === "stop") ?? null;
  const stop = first ? (first.code === "no_accounts" || first.code === "account" || first.words.startsWith(NETWORKS[first.network].label) ? first.words : `${NETWORKS[first.network].label}: ${first.words}`) : null;
  return { targets, general, stop };
}

export { CARD_FAILED };

/** For publishing again, only the lines that did not go. */
export function goingTo(view: Pick<PostView, "accounts" | "targets">): AccountView[] {
  const failed = view.targets.filter((t) => t.state === "failed").map((t) => t.accountId);
  const again = view.targets.some((t) => t.state === "published" || t.state === "unknown" || t.state === "failed");
  return again ? view.accounts.filter((a) => failed.includes(a.id)) : view.accounts;
}

export function askedWhere(view: Pick<PostView, "accounts" | "targets">): string {
  // Another network posted to by hand goes by the name it was given, never "Another network".
  const labels = [...new Set(goingTo(view).map((a) => a.networkLabel))];
  return labels.length <= 1 ? (labels[0] ?? "nowhere") : `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/** A release carries it, so an ask made since is refused. */
export function askPrint(post: Pick<PostRow, "askedVersion" | "askedFor" | "askNote" | "askedAt">): string {
  return createHash("sha256").update(`${post.askedVersion ?? ""}|${post.askedFor?.toISOString() ?? ""}|${post.askNote ?? ""}|${post.askedAt?.toISOString() ?? ""}`).digest("hex").slice(0, 16);
}
