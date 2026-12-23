import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { blog, images, jobOutbox, listeningFeeds, postFeeds, posts, users, type PostFeedRow } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import type { Via } from "@/lib/outward/hold";
import { pageTexts } from "@/lib/pages/document";
import type { PageDocument } from "@/lib/pages/document";
import { storeImage } from "@/lib/design/images";
import { listAccounts, type AccountView } from "./accounts";
import { nextFreeTimes } from "./free-times";
import { socialRequest } from "./http";
import type { NetworkId } from "./networks/types";
import { postingTimesOf } from "./posting-times";
import { createPost, createPostWithOwnCard } from "./posts";
import { takenTimes } from "./queue";
import { renderTarget } from "./render";
import { signaturesOf } from "./signatures";
import { POST_LIMITS } from "./words";

/**
 * Never a post: nothing here schedules, asks or releases. A draft carries what the post or feed itself publishes,
 * each network that cannot take it all given its own cut version; "Title, link and 300 characters only" keeps just
 * that, with no picture. A feed is a publisher's own content, not a mention, so listening's keeping rules do not
 * apply; a feed whose rights forbid reuse makes no drafts.
 */

export const FEED_DRAFT_LIMITS = { wordsBefore: 100, short: 300, pictureBytes: 10_000_000, pictureMs: 20_000 } as const;

export const FEED_REFUSE = {
  manage: "Only a person who can manage this changes where drafts come from.",
  agent: "Where drafts come from is a person's choice: an assistant cannot switch it.",
  accounts: "Choose the company's accounts the drafts are for.",
  notCompany: "Drafts from the blog are the company's: choose the company's own accounts.",
  words: `Words before take at most ${FEED_DRAFT_LIMITS.wordsBefore} characters.`,
  kind: 'Choose kind "blog", or "feed" with feed_id from get_post_feeds.',
  feed: "No feed by that id: get_post_feeds lists the feeds listening reads.",
  perDay: "Drafts a day: a whole number from 1 to 10.",
} as const;

export const FEED_NOTES = {
  noAccount: (headline: string) => `None of its accounts is connected now: no draft was made for "${headline}".`,
  rights: "This feed's rights forbid reuse: it makes no drafts.",
  link: (title: string, link: string) => `The draft of "${title}" has no link: ${link.length > 80 ? `${link.slice(0, 79)}…` : link} is not an https address. Add the link on the draft.`,
  skipped: (n: number) => `${n} ${n === 1 ? "entry was" : "entries were"} skipped: this feed publishes more than its daily limit, and an entry not drafted within 7 days, or past a week of drafts waiting, is left.`,
  noPerson: (headline: string) => `The person who switched this on can no longer use it: no draft was made for "${headline}". Switch it on again.`,
} as const;

export interface PostFeedView {
  id: string | null;
  kind: "blog" | "feed";
  feed: { id: string; title: string; url: string } | null;
  perDay: number;
  isOn: boolean;
  accountIds: string[];
  wordsBefore: string;
  plan: boolean;
  shortOnly: boolean;
  made: number;
  lastMadeAt: Date | null;
  lastNote: string | null;
  setBy: string | null;
  setAt: Date | null;
}

const viewOf = (row: PostFeedRow | null, setBy: string | null, feed: PostFeedView["feed"] = null): PostFeedView => ({
  id: row?.id ?? null,
  kind: feed ? "feed" : "blog",
  feed,
  perDay: row?.perDay ?? 3,
  isOn: row?.isOn ?? false,
  accountIds: row?.accountIds ?? [],
  wordsBefore: row?.wordsBefore ?? "",
  plan: row?.plan ?? true,
  shortOnly: row?.shortOnly ?? false,
  made: row?.made ?? 0,
  lastMadeAt: row?.lastMadeAt ?? null,
  lastNote: row?.lastNote ?? null,
  setBy,
  setAt: row?.setAt ?? null,
});

async function blogRow(dbx: DbOrTx): Promise<PostFeedRow | null> {
  const [row] = await dbx.select().from(postFeeds).where(eq(postFeeds.kind, "blog")).limit(1);
  return row ?? null;
}

export async function listPostFeeds(dbx: DbOrTx): Promise<{ blog: PostFeedView; feeds: PostFeedView[] }> {
  const [rows, feeds] = await Promise.all([dbx.select().from(postFeeds), dbx.select().from(listeningFeeds).orderBy(asc(listeningFeeds.addedAt))]);
  const setters = [...new Set(rows.map((r) => r.setBy).filter((x): x is string => !!x))];
  const names = new Map(setters.length ? (await dbx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, setters))).map((u) => [u.id, u.name]) : []);
  const blogRow_ = rows.find((r) => r.kind === "blog") ?? null;
  return {
    blog: viewOf(blogRow_, blogRow_?.setBy ? (names.get(blogRow_.setBy) ?? null) : null),
    feeds: feeds.map((f) => {
      const row = rows.find((r) => r.feedId === f.id) ?? null;
      return viewOf(row, row?.setBy ? (names.get(row.setBy) ?? null) : null, { id: f.id, title: f.title || f.url, url: f.url });
    }),
  };
}

/**
 * A manager's; an assistant is refused. Switching it on starts from now: nothing already published is drafted. Never
 * held: it posts nothing.
 */
export async function setPostFeed(
  db: Db,
  by: User,
  source: { kind: "blog" } | { kind: "feed"; feedId: unknown },
  input: { isOn?: unknown; accountIds?: unknown; wordsBefore?: unknown; plan?: unknown; shortOnly?: unknown; perDay?: unknown },
  via: Via,
  now: Date = new Date(),
): Promise<Refused | PostFeedView> {
  return db.transaction((tx) => setPostFeedIn(tx, by, source, input, via, now));
}

/** In the caller's transaction (Compliance's presets), with every rule it keeps. */
export async function setPostFeedIn(
  tx: Tx,
  by: User,
  source: { kind: "blog" } | { kind: "feed"; feedId: unknown },
  input: Parameters<typeof setPostFeed>[3],
  via: Via,
  now: Date = new Date(),
): Promise<Refused | PostFeedView> {
  if (by.kind === "agent") return { error: FEED_REFUSE.agent };
  if (!canManage(by)) return { error: FEED_REFUSE.manage };
  let feed: PostFeedView["feed"] = null;
  if (source.kind === "feed") {
    const [f] = typeof source.feedId === "string" ? await tx.select().from(listeningFeeds).where(eq(listeningFeeds.id, source.feedId)).limit(1) : [];
    if (!f) return { error: FEED_REFUSE.feed };
    feed = { id: f.id, title: f.title || f.url, url: f.url };
  }
  const [before] = await tx.select().from(postFeeds).where(feed ? eq(postFeeds.feedId, feed.id) : eq(postFeeds.kind, "blog")).limit(1);
  const isOn = typeof input.isOn === "boolean" ? input.isOn : (before?.isOn ?? false);
  let accountIds = before?.accountIds ?? [];
  if (input.accountIds !== undefined) {
    if (!Array.isArray(input.accountIds) || input.accountIds.some((x) => typeof x !== "string")) return { error: FEED_REFUSE.accounts };
    const company = new Set((await listAccounts(tx, by, { whose: "company" })).map((a) => a.id));
    const ids = [...new Set(input.accountIds as string[])];
    if (ids.some((id) => !company.has(id))) return { error: FEED_REFUSE.notCompany };
    accountIds = ids;
  }
  if (isOn && !accountIds.length) return { error: FEED_REFUSE.accounts };
  const wordsBefore = input.wordsBefore === undefined ? (before?.wordsBefore ?? "") : typeof input.wordsBefore === "string" ? input.wordsBefore.trim() : null;
  if (wordsBefore === null || wordsBefore.length > FEED_DRAFT_LIMITS.wordsBefore) return { error: FEED_REFUSE.words };
  const perDay = input.perDay === undefined ? (before?.perDay ?? 3) : input.perDay;
  if (typeof perDay !== "number" || !Number.isInteger(perDay) || perDay < 1 || perDay > 10) return { error: FEED_REFUSE.perDay };
  const plan = typeof input.plan === "boolean" ? input.plan : (before?.plan ?? true);
  const shortOnly = typeof input.shortOnly === "boolean" ? input.shortOnly : (before?.shortOnly ?? false);
  const switchedOn = isOn && !before?.isOn;
  // Switched off, the entries it kept go: another site's content is not held for a feed that makes none.
  const values = { isOn, accountIds, wordsBefore, perDay, plan, shortOnly, setBy: by.id, setAt: now, ...(switchedOn ? { seenSince: now, firstSeen: {} } : {}), ...(isOn ? {} : { waiting: [] }), ...(isOn && shortOnly && before && !before.shortOnly ? { waiting: before.waiting.map((p) => draftNeeds(p, true)) } : {}) };
  const [row] = before
    ? await tx.update(postFeeds).set(values).where(eq(postFeeds.id, before.id)).returning()
    : await tx.insert(postFeeds).values({ id: newId("pfd"), kind: feed ? "feed" : "blog", feedId: feed?.id ?? null, ...values, seenSince: isOn ? now : null }).returning();
  await writeAudit(tx, {
    actor: { type: "user", id: by.id },
    action: "post_feed.set",
    // A source never set has no row, and Compliance reads its changes by the source.
    targetType: "post_feed",
    targetId: feed ? feed.id : "blog",
    meta: { kind: feed ? "feed" : "blog", ...(feed ? { feed_id: feed.id } : {}), on: isOn, accounts: accountIds.length, plan, short_only: shortOnly, ...(feed ? { per_day: perDay } : {}), ...(via === "tool" ? { via: "tool" } : {}) },
  });
  return viewOf(row!, by.name, feed);
}

export const setBlogSource = (db: Db, by: User, input: Parameters<typeof setPostFeed>[3], via: Via, now: Date = new Date()) => setPostFeed(db, by, { kind: "blog" }, input, via, now);

/**
 * In the transaction that puts a post live for the first time; the draft is made after it commits, so nothing of
 * social's can outlive a go-live that rolled back.
 */
export async function blogPostWentLive(tx: Tx, blogPostId: string, now: Date): Promise<void> {
  const source = await blogRow(tx);
  if (!source?.isOn) return;
  await enqueueJob(tx, "social.blog_draft", { blogPostId }, { runAt: now, idempotencyKey: `social.blog_draft:${blogPostId}` });
}

function bodyParagraphs(blocks: unknown[]): string[] {
  const kept = blocks.filter((b) => typeof b === "object" && b !== null && ["text", "heading", "quote"].includes((b as { type?: string }).type ?? ""));
  return pageTexts({ blocks: kept, settings: { title: "", description: "" } } as unknown as PageDocument)
    .flatMap((t) => t.split(/\n+/))
    .map((t) => t.trim())
    .filter(Boolean);
}

export function cutAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.]+$/, "")}…`;
}

/** Words before lead either way. */
export function blogDraftText(input: { headline: string; standfirst: string; description: string; body: string[]; feed: "full" | "summary"; wordsBefore: string; shortOnly: boolean }): string {
  const lead = input.wordsBefore ? `${input.wordsBefore} ` : "";
  const about = input.description || input.standfirst;
  if (input.shortOnly) return [`${lead}${input.headline}`, about ? cutAtWord(about, FEED_DRAFT_LIMITS.short) : ""].filter(Boolean).join("\n\n");
  const parts = [`${lead}${input.headline}`, input.standfirst || input.description, ...(input.feed === "full" ? input.body : [])].filter(Boolean);
  return cutAtWord(parts.join("\n\n"), POST_LIMITS.text);
}

/** As the composer counts it, its link and signature included. Only the networks that need one. */
export function fitVersions(
  text: string,
  link: { url: string; title: string; description: string } | null,
  accounts: ReadonlyArray<Pick<AccountView, "network" | "handle" | "limits"> & { signature?: string | null }>,
): Partial<Record<NetworkId, { text: string }>> {
  const out: Partial<Record<NetworkId, { text: string }>> = {};
  const draft = (t: string) => ({ text: t, versions: {}, link: link ? { url: link.url, title: link.title, description: link.description, image: null, fetch: "ok" as const } : null, media: [] });
  for (const a of accounts) {
    if (out[a.network]) continue;
    const account = { network: a.network, handle: a.handle, limits: a.limits, signature: a.signature ?? null };
    const fits = (t: string) => {
      const r = renderTarget(draft(t), account);
      return r.length.used <= r.length.max;
    };
    if (fits(text)) continue;
    let lo = 1;
    let hi = text.length;
    let best = "";
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const t = cutAtWord(text, mid);
      if (fits(t)) {
        best = t;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    out[a.network] = { text: best };
  }
  return out;
}

const DAY = 86_400_000;

/** That no other draft from the blog or a feed already plans, or null. */
async function plannedTime(dbx: DbOrTx, accounts: readonly AccountView[], now: Date): Promise<Date | null> {
  const ids = accounts.map((a) => a.id);
  const to = new Date(now.getTime() + 61 * DAY);
  const [schedules, taken, drafts] = await Promise.all([
    postingTimesOf(dbx, ids),
    takenTimes(dbx, ids, now, to),
    dbx
      .select({ at: posts.publishAt })
      .from(posts)
      .where(and(eq(posts.state, "draft"), isNotNull(posts.publishAt), inArray(sql`${posts.madeFrom}->>'kind'`, ["blog_post", "feed"]), sql`${posts.publishAt} >= ${now.toISOString()}::timestamptz`)),
  ]);
  const planned = drafts.map((d) => d.at!);
  const free = nextFreeTimes({
    schedules: accounts.map((a) => ({ accountId: a.id, label: a.networkLabel, zone: schedules.get(a.id)?.zone ?? "UTC", times: schedules.get(a.id)?.times ?? [] })),
    taken: Object.fromEntries(ids.map((id) => [id, [...(taken[id] ?? []), ...planned]])),
    from: now,
  });
  return "times" in free ? free.times[0]! : null;
}

/** Made once (the unique `made_from` key). A post that went live before the source was switched on makes none. */
export async function runBlogDraft(db: Db, blogPostId: string, now: Date = new Date()): Promise<"made" | "none" | "already"> {
  const source = await blogRow(db);
  if (!source?.isOn) return "none";
  const { postView } = await import("@/lib/blog/posts");
  const { libraryObject } = await import("@/lib/blog/share");
  const view = await postView(db, blogPostId);
  if (!view?.live || view.post.archivedAt) return "none";
  if (source.seenSince && view.post.firstPublishedAt && view.post.firstPublishedAt.getTime() < source.seenSince.getTime()) return "none";
  const { head, settings, blocks } = view.live.document;
  const note = async (words: string) => void (await db.update(postFeeds).set({ lastNote: words }).where(eq(postFeeds.id, source.id)));
  const [person] = source.setBy ? await db.select().from(users).where(eq(users.id, source.setBy)).limit(1) : [];
  if (!person || !canManage(person as User)) {
    await note(FEED_NOTES.noPerson(head.headline));
    return "none";
  }
  const by = person as User;
  const accounts = (await listAccounts(db, by, { whose: "company" })).filter((a) => source.accountIds.includes(a.id) && a.state !== "disconnected");
  if (!accounts.length) {
    await note(FEED_NOTES.noAccount(head.headline));
    return "none";
  }
  const [b] = await db.select({ look: blog.look }).from(blog).limit(1);
  const feed = (b?.look as { feed?: "full" | "summary" } | undefined)?.feed === "summary" ? "summary" : "full";
  const description = settings.description || head.standfirst;
  const text = blogDraftText({ headline: head.headline, standfirst: head.standfirst, description: settings.description, body: bodyParagraphs(blocks as unknown[]), feed, wordsBefore: source.wordsBefore, shortOnly: source.shortOnly });
  const card = { url: view.address, title: settings.title || head.headline, description };
  const signatures = await signaturesOf(db, accounts.map((a) => a.id));
  const versions = fitVersions(text, card, accounts.map((a) => ({ ...a, signature: signatures.get(a.id) ?? null })));
  const publishAt = source.plan ? await plannedTime(db, accounts, now) : null;
  try {
    const made = await db.transaction(async (tx) => {
      const row = await createPostWithOwnCard(
        tx,
        by,
        {
          name: head.headline,
          // A made name, never one the search reads.
          nameMade: true,
          text,
          versions,
          link: { ...card, imageObjectKey: source.shortOnly ? null : await libraryObject(tx, settings.image || head.cover.src) },
          publishAt,
          accountIds: accounts.map((a) => a.id),
          from: "blog_post",
          madeFrom: { kind: "blog_post", key: blogPostId, title: head.headline },
        },
        now,
      );
      if ("error" in row) return row;
      await tx.update(postFeeds).set({ made: sql`${postFeeds.made} + 1`, lastMadeAt: now, lastNote: null }).where(eq(postFeeds.id, source.id));
      await writeAudit(tx, { actor: { type: "system" }, action: "post.drafted_from_feed", targetType: "post", targetId: row.id, meta: { kind: "blog", blog_post_id: blogPostId } });
      return row;
    });
    if ("error" in made) {
      await note(`${made.error} No draft was made for "${head.headline}".`);
      return "none";
    }
    return "made";
  } catch (err) {
    if (isUniqueViolation(err)) return "already";
    throw err;
  }
}

export interface FeedEntryForDraft {
  key: string;
  title: string;
  link: string;
  summary: string;
  content: string;
  pictures: string[];
  /** ISO; past 7 days its job makes no draft. */
  published?: string;
}

export const FEED_READ_EVERY_MS = 30 * 60_000;
const UTC_DAY = 86_400_000;

/** Its id, or its normalised address when it has none. */
async function entryKey(feedId: string, e: { id: string; link: string }): Promise<string> {
  const { urlKeyOf } = await import("@/lib/listening/url-key");
  return `${feedId}:${e.id === e.link ? (urlKeyOf(e.link) ?? e.link) : e.id}`;
}

/** Not drafted within this long of publishing: never drafted. */
export const FEED_ENTRY_MAX_AGE_MS = 7 * UTC_DAY;

const utcDay = (now: Date) => new Date(Math.floor(now.getTime() / UTC_DAY) * UTC_DAY);

async function madeToday(dbx: DbOrTx, postFeedId: string, now: Date): Promise<number> {
  const [today] = await dbx.select({ n: sql<number>`count(*)::int` }).from(posts).where(and(sql`${posts.madeFrom}->>'feed' = ${postFeedId}`, gte(posts.createdAt, utcDay(now))));
  return today?.n ?? 0;
}

/**
 * In `first_seen`: when the feed's first full read since it was switched on happened. Never an entry's key: those
 * hold a colon.
 */
const BASELINE = ".baseline";

function draftNeeds(p: FeedEntryForDraft, shortOnly: boolean): FeedEntryForDraft {
  if (!shortOnly) return p;
  return { ...p, summary: p.summary || cutAtWord(p.content, FEED_DRAFT_LIMITS.short), content: "", pictures: [] };
}

/**
 * `null` when the feed answered "not changed"; it is marked read either way. Newest first, as many as the day has
 * room for are queued, never an entry twice, and the rest are kept on the row for the next read. A feed whose rights
 * forbid reuse makes none and keeps none.
 */
export async function feedEntriesRead(dbx: DbOrTx, feedId: string, feed: { rights: string | null; entries: ReadonlyArray<{ id: string; link: string; title: string | null; summary: string | null; content?: string | null; pictures?: string[]; published: Date | null }> } | null, now: Date): Promise<number> {
  const [row] = await dbx.select().from(postFeeds).where(and(eq(postFeeds.feedId, feedId), eq(postFeeds.isOn, true))).limit(1);
  if (!row) return 0;
  await dbx.update(postFeeds).set({ readAt: now }).where(eq(postFeeds.id, row.id));
  if (feed) {
    const { rightsForbidReuse } = await import("@/lib/listening/sources/feed-parse");
    if (rightsForbidReuse(feed.rights)) {
      await dbx.update(postFeeds).set({ lastNote: FEED_NOTES.rights, waiting: [] }).where(eq(postFeeds.id, row.id));
      return 0;
    }
  }
  const since = row.seenSince?.getTime() ?? now.getTime();
  const cut = now.getTime() - FEED_ENTRY_MAX_AGE_MS;
  // An entry with no date is dated by when its reads first saw it. The first full read after the feed is switched on
  // only marks what it already lists, so "switching it on starts from now" holds for them too.
  const keyedAll = await Promise.all((feed?.entries ?? []).map(async (e) => ({ e, key: await entryKey(feedId, e) })));
  const baselined = BASELINE in row.firstSeen;
  const firstSeen: Record<string, string> = feed ? { [BASELINE]: row.firstSeen[BASELINE] ?? now.toISOString() } : {};
  for (const { e, key } of keyedAll) if (!e.published) firstSeen[key] = row.firstSeen[key] ?? (baselined ? now : (row.seenSince ?? now)).toISOString();
  const dated = keyedAll.map(({ e, key }) => ({ e, key, published: e.published ?? new Date(firstSeen[key]!) }));
  const fresh = dated
    .filter((d) => d.published.getTime() > since)
    // What is kept on the row is bounded by the code, never by the feed.
    .map(({ e, key, published }): FeedEntryForDraft => ({ key, title: cutAtWord(e.title ?? "", FEED_DRAFT_LIMITS.short), link: e.link, summary: cutAtWord(e.summary ?? "", FEED_DRAFT_LIMITS.short), content: e.content ?? e.summary ?? "", pictures: e.pictures ?? [], published: published.toISOString() }));
  const byKey = new Map<string, FeedEntryForDraft>();
  for (const p of [...row.waiting, ...fresh]) byKey.set(p.key, p);
  const keys = [...byKey.keys()];
  const drafted = new Set(keys.length ? (await dbx.select({ key: sql<string>`${posts.madeFrom}->>'key'` }).from(posts).where(and(sql`${posts.madeFrom}->>'kind' = 'feed'`, inArray(sql`${posts.madeFrom}->>'key'`, keys)))).map((r) => r.key) : []);
  const waitingKeys = new Set(
    (await dbx.select({ key: sql<string>`${jobOutbox.payload}->'entry'->>'key'` }).from(jobOutbox).where(and(eq(jobOutbox.kind, "social.feed_draft"), inArray(jobOutbox.status, ["pending", "running"]), sql`${jobOutbox.payload}->>'postFeedId' = ${row.id}`))).map((r) => r.key),
  );
  const at = (p: FeedEntryForDraft) => Date.parse(p.published ?? "") || 0;
  const open = [...byKey.values()].filter((p) => !drafted.has(p.key) && !waitingKeys.has(p.key));
  const tooOld = open.filter((p) => at(p) <= cut).length;
  const candidates = open.filter((p) => at(p) > cut).sort((a, b) => at(b) - at(a));
  const room = Math.max(0, row.perDay - (await madeToday(dbx, row.id, now)) - waitingKeys.size);
  let queued = 0;
  for (const p of candidates.slice(0, room)) {
    if (await enqueueJob(dbx, "social.feed_draft", { postFeedId: row.id, entry: draftNeeds(p, row.shortOnly) }, { runAt: now, idempotencyKey: `social.feed_draft:${p.key}:${now.toISOString()}` })) queued++;
  }
  // At most a week of drafts, the newest.
  const kept = candidates.slice(room, room + row.perDay * 7).map((p) => draftNeeds(p, row.shortOnly));
  // Counted with the old ones, so the row's number is the whole truth.
  const skipped = tooOld + Math.max(0, candidates.length - room - row.perDay * 7);
  // An unchanged read keeps them as they are.
  await dbx.update(postFeeds).set({ waiting: kept, ...(feed ? { firstSeen } : {}), ...(skipped ? { lastNote: FEED_NOTES.skipped(skipped) } : {}) }).where(eq(postFeeds.id, row.id));
  return queued;
}

export function feedDraftText(e: Pick<FeedEntryForDraft, "title" | "summary" | "content">, wordsBefore: string, shortOnly: boolean): string {
  const lead = wordsBefore ? `${wordsBefore} ` : "";
  const body = shortOnly ? cutAtWord(e.summary || e.content, FEED_DRAFT_LIMITS.short) : e.content || e.summary;
  return cutAtWord([`${lead}${e.title}`.trim(), body].filter(Boolean).join("\n\n"), POST_LIMITS.text);
}

/**
 * Made once (the unique `made_from` key). Over the day's number, or past 7 days old, the job ends and never re-queues
 * anything by itself.
 */
export async function runFeedDraft(db: Db, postFeedId: string, entry: FeedEntryForDraft, now: Date = new Date()): Promise<"made" | "none" | "already" | "later"> {
  const [source] = await db.select().from(postFeeds).where(eq(postFeeds.id, postFeedId)).limit(1);
  if (!source?.isOn || source.kind !== "feed") return "none";
  const [had] = await db.select({ id: posts.id }).from(posts).where(and(sql`${posts.madeFrom}->>'kind' = 'feed'`, sql`${posts.madeFrom}->>'key' = ${entry.key}`)).limit(1);
  if (had) return "already";
  if (entry.published && now.getTime() - Date.parse(entry.published) > FEED_ENTRY_MAX_AGE_MS) return "none";
  if ((await madeToday(db, source.id, now)) >= source.perDay) return "later";
  const title = entry.title || entry.link;
  const note = async (words: string) => void (await db.update(postFeeds).set({ lastNote: words }).where(eq(postFeeds.id, source.id)));
  const [person] = source.setBy ? await db.select().from(users).where(eq(users.id, source.setBy)).limit(1) : [];
  if (!person || !canManage(person as User)) {
    await note(FEED_NOTES.noPerson(title));
    return "none";
  }
  const by = person as User;
  const accounts = (await listAccounts(db, by, { whose: "company" })).filter((a) => source.accountIds.includes(a.id) && a.state !== "disconnected");
  if (!accounts.length) {
    await note(FEED_NOTES.noAccount(title));
    return "none";
  }
  const text = feedDraftText(entry, source.wordsBefore, source.shortOnly);
  const card = { url: entry.link, title: entry.title.slice(0, 300), description: cutAtWord(entry.summary, FEED_DRAFT_LIMITS.short) };
  // An https address within the limit. Else the draft goes without it, and the row says so.
  const linkOk = /^https:\/\/\S+$/i.test(entry.link) && entry.link.length <= POST_LIMITS.link && URL.canParse(entry.link);
  const signatures = await signaturesOf(db, accounts.map((a) => a.id));
  const versions = fitVersions(text, linkOk ? card : null, accounts.map((a) => ({ ...a, signature: signatures.get(a.id) ?? null })));
  const publishAt = source.plan ? await plannedTime(db, accounts, now) : null;
  // Under the feed's own lock, so two workers running two of its entries at once never pass the count together.
  const made = await db
    .transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`post_feed:${source.id}`}))`);
      const [made_] = await tx.select({ id: posts.id }).from(posts).where(and(sql`${posts.madeFrom}->>'kind' = 'feed'`, sql`${posts.madeFrom}->>'key' = ${entry.key}`)).limit(1);
      if (made_) return "already" as const;
      if ((await madeToday(tx, source.id, now)) >= source.perDay) return "later" as const;
      // Its publisher's own content, not a mention: listening's stripCopies has nothing here.
      return createPost(
        tx as unknown as Db,
        by,
        {
          whose: "company",
          name: cutAtWord(title, POST_LIMITS.name),
          // A made name, never one the search reads.
          nameMade: true,
          text,
          versions,
          ...(linkOk ? { link_kept: { url: entry.link, title: card.title, description: card.description, card_image: null, fetched_at: now.toISOString(), fetch: "ok" as const } } : {}),
          accountIds: accounts.map((a) => a.id),
          ...(publishAt ? { publishAt: publishAt.toISOString() } : {}),
          madeFrom: { kind: "feed", feed: source.id, key: entry.key, title },
        },
        now,
      );
    })
    .catch((err: unknown) => {
      if (isUniqueViolation(err)) return "already" as const;
      throw err;
    });
  if (made === "already" || made === "later") return made;
  if ("error" in made) {
    await note(`${made.error} No draft was made for "${title}".`);
    return "none";
  }
  await db.update(postFeeds).set({ made: sql`${postFeeds.made} + 1`, lastMadeAt: now, lastNote: linkOk ? null : FEED_NOTES.link(title, entry.link) }).where(eq(postFeeds.id, source.id));
  await writeAudit(db, { actor: { type: "system" }, action: "post.drafted_from_feed", targetType: "post", targetId: made.id, meta: { kind: "feed", post_feed_id: source.id } });
  // Fetched only now the draft is made, so a run that finds it made already leaves nothing in the library.
  if (!source.shortOnly && entry.pictures.length) await attachPictures(db, by, { id: made.id, version: made.version }, entry.pictures, now);
  return "made";
}

/** Through the guard: null when it cannot be fetched or kept. */
async function fetchPicture(db: Db, by: User, url: string): Promise<string | null> {
  try {
    const res = await socialRequest({ method: "GET", url, maxBytes: FEED_DRAFT_LIMITS.pictureBytes, timeoutMs: FEED_DRAFT_LIMITS.pictureMs });
    if (res.status !== 200) return null;
    const kept = await storeImage(db, by, { bytes: res.body, filename: decodeURIComponent(new URL(url).pathname.split("/").pop() || "picture") });
    return "error" in kept ? null : kept.id;
  } catch {
    return null;
  }
}

/**
 * Only while it is still the draft that was made, at its version: a person who changed it meanwhile keeps what they
 * made, and the fetched pictures are removed.
 */
export async function attachPictures(db: Db, by: User, draft: { id: string; version: number }, urls: readonly string[], now: Date = new Date()): Promise<number> {
  const media: Array<{ image_id: string; alt: string }> = [];
  for (const url of urls.slice(0, 4)) {
    const got = await fetchPicture(db, by, url);
    if (got) media.push({ image_id: got, alt: "" });
  }
  if (!media.length) return 0;
  const written = await db
    .update(posts)
    .set({ media, version: sql`${posts.version} + 1`, updatedAt: now })
    .where(and(eq(posts.id, draft.id), eq(posts.state, "draft"), eq(posts.version, draft.version)))
    .returning({ id: posts.id });
  if (written.length) return media.length;
  await removeImages(db, media.map((m) => m.image_id));
  return 0;
}

async function removeImages(db: Db, ids: readonly string[]): Promise<void> {
  const { deleteObject } = await import("@/lib/storage");
  const gone = await db.delete(images).where(inArray(images.id, [...ids])).returning({ name: images.name, smallName: images.smallName });
  for (const g of gone) for (const name of [g.name, g.smallName]) if (name) await deleteObject(`images/${name}`).catch(() => {});
}

/** Listening's read marks the feeds it reads, so a feed is never read twice in a cycle. */
export async function queueDueFeedReads(db: Db, now: Date): Promise<number> {
  const due = await db
    .select({ id: postFeeds.id })
    .from(postFeeds)
    .where(and(eq(postFeeds.kind, "feed"), eq(postFeeds.isOn, true), or(isNull(postFeeds.readAt), lt(postFeeds.readAt, new Date(now.getTime() - FEED_READ_EVERY_MS)))));
  const bucket = Math.floor(now.getTime() / FEED_READ_EVERY_MS);
  for (const d of due) await enqueueJob(db, "social.read_feed", { postFeedId: d.id }, { runAt: now, idempotencyKey: `social.read_feed:${d.id}:${bucket}` });
  return due.length;
}

/** Through listening's own fetch (its guard, its limits). */
export async function runReadFeed(db: Db, postFeedId: string, now: Date = new Date()): Promise<number> {
  const [source] = await db.select().from(postFeeds).where(eq(postFeeds.id, postFeedId)).limit(1);
  if (!source?.isOn || !source.feedId) return 0;
  if (source.readAt && now.getTime() - source.readAt.getTime() < FEED_READ_EVERY_MS) return 0;
  const [feedRow] = await db.select().from(listeningFeeds).where(eq(listeningFeeds.id, source.feedId)).limit(1);
  if (!feedRow) return 0;
  const { fetchFeed } = await import("@/lib/listening/sources/feeds");
  try {
    const got = await fetchFeed(feedRow.url, now, { etag: source.etag, lastModified: source.lastModified });
    if (got.unchanged) return feedEntriesRead(db, feedRow.id, null, now);
    if (!got.feed) {
      await db.update(postFeeds).set({ readAt: now, lastNote: "Its address no longer answers with a feed." }).where(eq(postFeeds.id, source.id));
      return 0;
    }
    await db.update(postFeeds).set({ etag: got.etag, lastModified: got.lastModified }).where(eq(postFeeds.id, source.id));
    return feedEntriesRead(db, feedRow.id, got.feed, now);
  } catch (err) {
    const { isSocialError, redact } = await import("./errors");
    await db.update(postFeeds).set({ readAt: now, lastNote: `It could not be read: ${redact(isSocialError(err) ? err.detail : err)}` }).where(eq(postFeeds.id, source.id));
    return 0;
  }
}
