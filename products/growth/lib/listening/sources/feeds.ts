import { asc, eq } from "drizzle-orm";
import { listeningFeeds } from "@/lib/db/schema";
import { isSocialError, redact } from "@/lib/social/errors";
import { feedEntriesRead } from "@/lib/social/feed-drafts";
import { urlKeyOf } from "../url-key";
import { feedText, parseFeed, type Feed, type FeedEntry } from "./feed-parse";
import { practiceFeed, practiceListening } from "./practice";
import { capWait, sourceGet, SLOW_DOWN_MS } from "./request";
import { SOURCE_REFUSE } from "./words";
import { defineSource } from "./types";
import type { Candidate, Cursor, ReadCtx } from "./types";

/**
 * Never the full text. A feed's host is one a person typed, so it gets the guard and no allowlist. One feed that
 * fails is said on its own row; the others are read.
 */

export const FEEDS_MAX = 50;
const FEED_ACCEPT = "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.1";
const FEED_BYTES = 3_000_000;
/** The first read keeps only the last week: an old story is not news heard now. */
const FIRST_LOOK_MS = 7 * 86_400_000;

export function candidateOfEntry(e: FeedEntry, feed: Pick<Feed, "title" | "language">): Candidate {
  return {
    remoteId: e.id,
    url: e.link,
    urlKey: urlKeyOf(e.link),
    title: e.title,
    words: e.summary,
    lang: feed.language ? feed.language.slice(0, 2).toLowerCase() : null,
    outlet: feed.title || null,
    publishedAt: e.published,
    links: e.links,
  };
}

export async function fetchFeed(url: string, now: Date, conditional: { etag?: string | null; lastModified?: string | null } = {}) {
  // Every feed is a practice one, read from no host.
  if (practiceListening()) return practiceFeed(url, now, conditional);
  const res = await sourceGet(url, {
    now,
    accept: FEED_ACCEPT,
    maxBytes: FEED_BYTES,
    headers: { ...(conditional.etag ? { "if-none-match": conditional.etag } : {}), ...(conditional.lastModified ? { "if-modified-since": conditional.lastModified } : {}) },
  });
  if (res.status === 304) return { unchanged: true as const };
  const text = feedText(res.body, res.headers["content-type"]);
  const feed = parseFeed(text, now);
  return { unchanged: false as const, feed, text, etag: res.headers.etag ?? null, lastModified: res.headers["last-modified"] ?? null };
}

/** Kept with the source's cursors (`feed:<id>`). */
interface FeedCursor extends Cursor {
  tried?: string;
  looked?: boolean;
  wait?: string;
}

type FeedUpdate = Partial<typeof listeningFeeds.$inferInsert>;

/**
 * A failure there is the composer's, said in the log: it never marks this feed as failing or loses what this read
 * found.
 */
async function handOver(ctx: ReadCtx, feedId: string, feed: Parameters<typeof feedEntriesRead>[2]): Promise<void> {
  try {
    await feedEntriesRead(ctx.db, feedId, feed, ctx.now);
  } catch (err) {
    console.error(`listening feeds: post drafts' handover for ${feedId}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * The change to its row is written only after what it found is stored, so a failed store reads the feed again in
 * full. On the first look an undated entry counts as old. A feed asking to slow down waits alone.
 */
async function readOne(ctx: ReadCtx, row: typeof listeningFeeds.$inferSelect, cursor: FeedCursor | null): Promise<{ candidates: Candidate[]; cursor: FeedCursor; update: FeedUpdate }> {
  const at = ctx.now.toISOString();
  try {
    const got = await fetchFeed(row.url, ctx.now, { etag: row.etag, lastModified: row.lastModified });
    // The same read serves the composer's drafts: nothing new, it is marked read.
    if (got.unchanged) {
      await handOver(ctx, row.id, null);
      return { candidates: [], cursor: { ...cursor, tried: at, wait: undefined }, update: { state: "ok", stateDetail: null, lastReadAt: ctx.now } };
    }
    if (!got.feed) return { candidates: [], cursor: { ...cursor, tried: at, wait: undefined }, update: { state: "not_a_feed", stateDetail: null, lastReadAt: ctx.now } };
    const feed = got.feed;
    // Every entry, not only this read's fresh ones: the composer keeps its own "since it was switched on" and its own
    // keys.
    await handOver(ctx, row.id, feed);
    const weekAgo = ctx.now.getTime() - FIRST_LOOK_MS;
    const fresh = cursor?.looked ? feed.entries : feed.entries.filter((e) => e.published && e.published.getTime() > weekAgo);
    return {
      candidates: fresh.map((e) => candidateOfEntry(e, { title: feed.title || row.title, language: feed.language })),
      cursor: { tried: at, looked: true },
      update: { state: "ok", stateDetail: null, lastReadAt: ctx.now, etag: got.etag, lastModified: got.lastModified, ...(feed.title ? { title: feed.title.slice(0, 200) } : {}) },
    };
  } catch (err) {
    if (isSocialError(err) && err.kind === "rate_limited") {
      const until = capWait(err.retryAfter && err.retryAfter > ctx.now ? err.retryAfter : new Date(ctx.now.getTime() + SLOW_DOWN_MS), ctx.now);
      return { candidates: [], cursor: { ...cursor, tried: at, wait: until.toISOString() }, update: { stateDetail: redact(err.detail) } };
    }
    return { candidates: [], cursor: { ...cursor, tried: at }, update: { state: "failing", stateDetail: redact(isSocialError(err) ? err.detail : err) } };
  }
}

export const feeds = defineSource({
  id: "feeds",
  label: "Feeds",
  covers: "The RSS and Atom feeds you add: a trade magazine, a blog, a forum's feed.",
  cannot: "Anything not in a feed you added.",
  terms: { url: "https://www.rssboard.org/rss-specification", read: "2026-12-04" },
  everyMinutes: 30,
  callsPerRun: FEEDS_MAX,
  searches: [],
  searchesBack: false,
  headlineStays: true,
  coverage: "link",
  materialLocation: "in a feed",
  editor: "feeds",
  watches: () => true,
  async setupProblem(db) {
    const [feed] = await db.select({ id: listeningFeeds.id }).from(listeningFeeds).limit(1);
    return feed ? null : SOURCE_REFUSE.feed;
  },
  async failing(db) {
    const feeds = await db.select({ state: listeningFeeds.state }).from(listeningFeeds);
    return feeds.length > 0 && feeds.every((feed) => feed.state !== "ok");
  },
  needs: "setup",
  sendsToAi: true,
  async read(ctx, terms) {
    void terms;
    const cursorOf = (id: string) => (ctx.cursors[`feed:${id}`] as FeedCursor | undefined) ?? null;
    // Tried longest ago first, so feeds that keep failing cannot starve the others within a run's calls.
    const rows = (await ctx.db.select().from(listeningFeeds).orderBy(asc(listeningFeeds.addedAt)).limit(FEEDS_MAX))
      .filter((r) => !cursorOf(r.id)?.wait || cursorOf(r.id)!.wait! <= ctx.now.toISOString())
      .sort((a, b) => (cursorOf(a.id)?.tried ?? "").localeCompare(cursorOf(b.id)?.tried ?? ""));
    const candidates: Candidate[] = [];
    const cursors: Record<string, Cursor> = {};
    const updates: Array<[string, FeedUpdate]> = [];
    for (const row of rows) {
      if (!ctx.call()) break;
      const got = await readOne(ctx, row, cursorOf(row.id));
      candidates.push(...got.candidates);
      cursors[`feed:${row.id}`] = got.cursor;
      updates.push([row.id, got.update]);
    }
    return {
      candidates,
      cursors,
      onStored: async () => {
        for (const [id, update] of updates) await ctx.db.update(listeningFeeds).set(update).where(eq(listeningFeeds.id, id));
      },
    };
  },
});
