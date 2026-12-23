import { eq } from "drizzle-orm";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import type { DbOrTx } from "@/lib/db/client";
import { listeningSources } from "@/lib/db/schema";
import { SocialError } from "@/lib/social/errors";
import { socialRequest } from "@/lib/social/http";
import { urlKeyOf } from "../url-key";
import { openSourceSecrets, sealSourceSecrets } from "./box";
import { failureOf, sourceGet } from "./request";
import { cursorAfter, failedCursor, stopsTheRun, windowFor } from "./window";
import { REDDIT_COPY, REDDIT_REFUSE } from "./words";
import { defineSource } from "./types";
import type { Candidate, Cursor, ReadCtx, TermQuery } from "./types";

/**
 * Off until a manager sets up the company's own approved app: Reddit approves every app before it reads anything.
 * Links only (its API has no comment search). Words and author are kept 48 hours, never sent to the AI, and a post
 * deleted or removed on Reddit loses them at the next check.
 */

const WWW = "https://www.reddit.com";
const OAUTH = "https://oauth.reddit.com";
const PER_PAGE = 100;
const PAGES_PER_TERM = 3;
const FIRST_LOOK_MS = 24 * 3_600_000;
/** Reddit's longest query. */
const QUERY_MAX = 512;

/** None of it secret. */
export interface RedditConfig {
  client_id?: string;
  username?: string;
  subreddits?: string[];
  approved_by?: string;
  approved_at?: string;
}

export interface RedditSecrets {
  secret: string;
  token?: string;
  tokenUntil?: string;
}

export const redditConfigOf = (config: Record<string, unknown>): RedditConfig => config as RedditConfig;

export const redditSetUp = (config: Record<string, unknown>, box: string | null): boolean => {
  const c = redditConfigOf(config);
  return !!(c.client_id && c.username && c.approved_by && openSourceSecrets<{ secret: string }>("reddit", box)?.secret);
};

/** Reddit's required form: `<platform>:<app ID>:<version> (by /u/<username>)` (Data API Wiki). */
export function userAgentOf(clientId: string, username: string): string {
  const version = readBuildStamp(process.env).release ?? "dev";
  return `web:${clientId}:${version} (by /u/${username})`;
}

/** The caller keeps it, or not. */
export async function fetchRedditToken(config: RedditConfig, secret: string, now: Date): Promise<{ token: string; until: string }> {
  if (!config.client_id || !config.username) throw new SocialError("refused", "Reddit's app is not set up.");
  const res = await socialRequest({
    method: "POST",
    url: `${WWW}/api/v1/access_token`,
    allow: [WWW],
    headers: {
      authorization: `Basic ${Buffer.from(`${config.client_id}:${secret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
      "user-agent": userAgentOf(config.client_id, config.username),
      accept: "application/json",
    },
    body: "grant_type=client_credentials",
  });
  if (res.status < 200 || res.status >= 300) throw failureOf(res, now);
  const got = res.json<{ access_token?: string; expires_in?: number }>();
  if (!got.access_token) throw new SocialError("refused", "Reddit gave no token for this app.");
  return { token: got.access_token, until: new Date(now.getTime() + Math.max(60, got.expires_in ?? 3600) * 1000).toISOString() };
}

/** Kept sealed, and used while it lasts. */
export async function redditToken(dbx: DbOrTx, config: RedditConfig, now: Date, opts: { fresh?: boolean } = {}): Promise<string> {
  const [row] = await dbx.select({ box: listeningSources.credentialBox }).from(listeningSources).where(eq(listeningSources.id, "reddit"));
  const secrets = openSourceSecrets<RedditSecrets>("reddit", row?.box ?? null);
  if (!secrets) throw new SocialError("refused", "Reddit's app is not set up.");
  if (!opts.fresh && secrets.token && secrets.tokenUntil && Date.parse(secrets.tokenUntil) > now.getTime() + 60_000) return secrets.token;
  const got = await fetchRedditToken(config, secrets.secret, now);
  await dbx.update(listeningSources).set({ credentialBox: sealSourceSecrets("reddit", { ...secrets, token: got.token, tokenUntil: got.until }) }).where(eq(listeningSources.id, "reddit"));
  return got.token;
}

interface Post {
  name: string;
  title?: string | null;
  selftext?: string | null;
  author?: string | null;
  author_fullname?: string | null;
  permalink?: string | null;
  url?: string | null;
  is_self?: boolean;
  subreddit_name_prefixed?: string | null;
  created_utc: number;
  score?: number | null;
  num_comments?: number | null;
  removed_by_category?: string | null;
}

export function queryOf(q: TermQuery): string | null {
  const v = q.term.t === "phrase" ? `"${q.term.v}"` : q.term.t === "word" ? q.term.v : null;
  return v && v.length <= QUERY_MAX ? v : null;
}

/** Its words and author are gone there, so they are never kept here. */
export const goneOnReddit = (p: Pick<Post, "author" | "selftext" | "removed_by_category">) =>
  p.author === "[deleted]" || !!p.removed_by_category || p.selftext === "[removed]" || p.selftext === "[deleted]";

/** Attributed as Reddit asks: a link back, the username, from Reddit. */
export function candidateOfPost(p: Post): Candidate {
  const author = p.author?.trim() || null;
  const link = !p.is_self && p.url && /^https?:\/\//i.test(p.url) ? p.url : null;
  return {
    remoteId: p.name,
    url: `${WWW}${p.permalink ?? `/comments/${p.name.replace(/^t3_/, "")}`}`,
    urlKey: link ? urlKeyOf(link) : null,
    title: p.title ?? null,
    words: p.selftext?.trim() || null,
    links: link ? [link] : [],
    author: author ? { name: author, handle: `u/${author}`, url: `${WWW}/user/${encodeURIComponent(author)}`, key: `reddit:${p.author_fullname ?? author}` } : null,
    outlet: p.subreddit_name_prefixed ?? null,
    publishedAt: new Date(p.created_utc * 1000),
    reach: { score: p.score ?? 0, comments: p.num_comments ?? 0 },
    keepHours: reddit.keepHours,
  };
}

async function search(ctx: ReadCtx, token: string, config: RedditConfig, query: string, after: string | null): Promise<{ posts: Post[]; after: string | null }> {
  const subs = (config.subreddits ?? []).filter(Boolean);
  const params = new URLSearchParams({ q: query, sort: "new", type: "link", limit: String(PER_PAGE), raw_json: "1", ...(subs.length ? { restrict_sr: "1" } : {}), ...(after ? { after } : {}) });
  const path = subs.length ? `/r/${subs.map(encodeURIComponent).join("+")}/search` : "/search";
  const res = await sourceGet(`${OAUTH}${path}?${params}`, { allow: [OAUTH], now: ctx.now, headers: { authorization: `Bearer ${token}`, "user-agent": userAgentOf(config.client_id!, config.username!) } });
  const listing = res.json<{ data?: { after?: string | null; children?: Array<{ kind: string; data: Post }> } }>();
  return { posts: (listing.data?.children ?? []).filter((c) => c.kind === "t3").map((c) => c.data), after: listing.data?.after ?? null };
}

export const reddit = defineSource({
  id: "reddit",
  label: "Reddit",
  covers: "Posts on Reddit that its search finds, through your own Reddit app.",
  cannot: "Comments (Reddit's API has no comment search), and anything past what your agreement with Reddit allows.",
  terms: { url: "https://support.reddithelp.com/hc/en-us/articles/16160319875092", read: "2026-12-04" },
  everyMinutes: 15,
  // Reddit allows 100 queries a minute per app (averaged over 10 minutes).
  callsPerRun: 30,
  searches: ["word", "phrase"],
  searchesBack: false,
  coverage: "post",
  editor: "reddit",
  setupProblem: (_db, row) => redditSetUp(row.config, row.credentialBox) ? null : REDDIT_REFUSE.notSetUp,
  showMissingWhenOff: true,
  caveat: REDDIT_COPY.never,
  needs: "setup",
  sendsToAi: false,
  keepHours: 48,
  async read(ctx, terms) {
    const config = redditConfigOf(ctx.config);
    const candidates: Candidate[] = [];
    const cursors: Record<string, Cursor> = {};
    let asked = 0;
    let failed = 0;
    let last: string | null = null;
    if (!ctx.call()) return { candidates, cursors };
    let token = await redditToken(ctx.db, config, ctx.now);
    for (const q of terms) {
      const query = queryOf(q);
      if (!query) continue;
      if (ctx.now.getTime() > ctx.deadline.getTime() || !ctx.call()) break;
      asked++;
      const w = windowFor(q.cursor, ctx.now.getTime() - FIRST_LOOK_MS);
      try {
        const posts: Post[] = [];
        let after: string | null = null;
        let full = false;
        for (let page = 0; ; page++) {
          let got: { posts: Post[]; after: string | null };
          try {
            got = await search(ctx, token, config, query, after);
          } catch (err) {
            // A token Reddit no longer takes: one new token, then the same page again.
            if (!(err instanceof SocialError) || err.kind !== "auth" || page > 0) throw err;
            token = await redditToken(ctx.db, config, ctx.now, { fresh: true });
            got = await search(ctx, token, config, query, after);
          }
          const inWindow = got.posts.filter((p) => p.created_utc * 1000 > w.from && (w.before === null || p.created_utc * 1000 < w.before));
          posts.push(...inWindow);
          // The next page while calls last; else the gap is read next time.
          full = got.posts.length >= PER_PAGE && Math.min(...got.posts.map((p) => p.created_utc * 1000)) > w.from;
          after = got.after;
          if (!full || !after || page >= PAGES_PER_TERM - 1 || !ctx.call()) break;
        }
        candidates.push(...posts.filter((p) => !goneOnReddit(p)).map(candidateOfPost));
        const times = posts.map((p) => p.created_utc * 1000);
        cursors[q.key] = cursorAfter(q.cursor, w, { newest: times.length ? Math.max(...times) : null, oldest: times.length ? Math.min(...times) : null }, full, (ms) => String(Math.floor(ms / 1000)));
      } catch (err) {
        if (stopsTheRun(err)) throw err;
        failed++;
        cursors[q.key] = failedCursor(q.cursor, err, ctx.now);
        last = String(cursors[q.key]!.error);
      }
    }
    return { candidates, cursors, failed: { asked, failed, last } };
  },
  async gone(ctx, remoteIds) {
    const config = redditConfigOf(ctx.config);
    const gone = new Set<string>();
    const asked: string[] = [];
    const ids = remoteIds.filter((id) => /^t3_[a-z0-9]+$/i.test(id));
    asked.push(...remoteIds.filter((id) => !/^t3_[a-z0-9]+$/i.test(id)));
    if (!ids.length || !ctx.call()) return { gone, asked };
    const token = await redditToken(ctx.db, config, ctx.now);
    for (let i = 0; i < ids.length; i += 100) {
      if (i > 0 && !ctx.call()) break;
      const batch = ids.slice(i, i + 100);
      const res = await sourceGet(`${OAUTH}/api/info?${new URLSearchParams({ id: batch.join(","), raw_json: "1" })}`, {
        allow: [OAUTH],
        now: ctx.now,
        headers: { authorization: `Bearer ${token}`, "user-agent": userAgentOf(config.client_id!, config.username!) },
      });
      const found = new Map((res.json<{ data?: { children?: Array<{ data: Post }> } }>().data?.children ?? []).map((c) => [c.data.name, c.data]));
      for (const id of batch) {
        const p = found.get(id);
        if (!p || goneOnReddit(p)) gone.add(id);
        asked.push(id);
      }
    }
    return { gone, asked };
  },
});
