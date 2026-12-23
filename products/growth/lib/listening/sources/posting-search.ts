import { and, asc, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { socialAccounts } from "@/lib/db/schema";
import { SERVICES } from "@/lib/social/services";
import { SocialError, isSocialError } from "@/lib/social/errors";
import { PRACTICE_SERVICE_KEY } from "@/lib/social/routes/practice-service";
import { API as zernio, HOSTS } from "@/lib/social/routes/zernio";
import { API as uploadPost } from "@/lib/social/routes/upload-post";
import { sourceGet } from "./request";
import { defineSource, type Candidate, type Cursor, type ReadCtx, type TermQuery } from "./types";

type Platform = "x" | "threads";
const serviceFor = { x: "zernio", threads: "upload_post" } as const;
const connect = {
  x: `Choose ${SERVICES.zernio.name} and connect a company X account with search permission. Check your reading allowance first.`,
  threads: `Choose ${SERVICES.upload_post.name} and connect a company Threads account. Reconnect older accounts to grant keyword search.`,
};

/** Use a connected company channel of the chosen service only. The key never lives in Listening. */
async function connection(db: DbOrTx, network: Platform) {
  const { chosenService, postingServiceStatus } = await import("@/lib/social/service-accounts");
  const status = await postingServiceStatus(db);
  if (status.id !== serviceFor[network] || status.practice || status.refused) return null;
  const rows = await db.select({ config: socialAccounts.config, remote: socialAccounts.remoteId, expires: socialAccounts.tokenExpiresAt })
    .from(socialAccounts).where(and(isNull(socialAccounts.ownerId), eq(socialAccounts.state, "connected"),
      eq(socialAccounts.network, network), eq(socialAccounts.route, "service")))
    .orderBy(asc(socialAccounts.connectedAt), asc(socialAccounts.id));
  const row = rows.find(a => (!a.expires || a.expires > new Date()) && (a.config.service === status.id || (a.config.service == null && status.id === "zernio")) && status.supports(a));
  if (!row) return null;
  const account = network === "x" ? row.config.serviceAccountId ?? row.remote : row.config.profile;
  if (typeof account !== "string" || !account || account.includes(",")) return null;
  const current = await chosenService(db);
  return current && current.id === status.id && !current.practice && current.key && current.key !== PRACTICE_SERVICE_KEY ? { key: current.key, account } : null;
}

type Post = {
  id?: string;
  text?: string;
  author_id?: string;
  author?: { id?: string; username?: string };
  username?: string;
  created_at?: string;
  createdAt?: string;
  timestamp?: string;
  permalink?: string;
};

function candidate(network: Platform, post: Post, from: number, now: number): Candidate[] {
  if (!post || typeof post.id !== "string" || !/^\d+$/.test(post.id) || typeof post.text !== "string") return [];
  const published = Date.parse(post.timestamp ?? post.createdAt ?? post.created_at ?? "");
  if (!Number.isFinite(published) || published < from || published > now) return [];
  const handle = post.username ?? post.author?.username;
  const author = post.author_id ?? post.author?.id ?? handle?.toLowerCase();
  let url = "https://x.com/i/status/" + post.id;
  if (network === "threads") {
    if (!post.permalink || !/^https:\/\/(?:www\.)?threads\.(?:net|com)\/@[\w.]+\/post\/[\w-]+\/?$/.test(post.permalink)) return [];
    url = post.permalink;
  }
  return [{ remoteId: post.id, network, words: post.text, publishedAt: new Date(published), url,
    author: author ? { handle, key: network + ":" + author } : null }];
}

async function read(network: Platform, ctx: ReadCtx, terms: readonly TermQuery[]) {
  const access = await connection(ctx.db, network);
  if (!access) throw new SocialError("refused", connect[network]);
  const x = network === "x";
  const candidates: Candidate[] = [];
  const cursors: Record<string, Cursor> = {};
  const now = ctx.now.getTime();
  for (const { key, term, cursor } of terms) {
    if (!ctx.call()) break;
    const query = term.t === "hashtag" ? "#" + term.v.replace(/^#/, "") : term.v;
    const from = Math.max(now - 6 * 86400_000, cursor?.since ? Date.parse(cursor.since) : now - 86400_000);
    const params = x
      ? new URLSearchParams({ accountId: access.account, query, sortOrder: "recency", limit: "10", startTime: new Date(from).toISOString() })
      : new URLSearchParams({ user: access.account, q: query, search_type: "RECENT", limit: "25", since: String(Math.floor(from / 1000)) });
    if (cursor?.cursor) params.set(x ? "cursor" : "after", cursor.cursor);
    const url = (x ? zernio + "/twitter/search?" : uploadPost + "/api/uploadposts/threads/search?") + params;
    try {
      const res = await sourceGet(url, { now: ctx.now, allow: x ? HOSTS : [uploadPost],
        headers: { authorization: (x ? "Bearer " : "Apikey ") + access.key } });
      const body = res.json<{ success?: boolean; tweets?: Post[]; items?: Post[]; nextCursor?: string; next_cursor?: string; has_more?: boolean; hasMore?: boolean }>();
      const posts = x ? body.tweets : body.items;
      if (body.success === false || !Array.isArray(posts)) throw new Error();
      const next = x ? body.nextCursor : body.has_more ? body.next_cursor : null;
      if ((x ? body.hasMore : body.has_more) && !next) throw new Error();
      if (next != null && (typeof next !== "string" || !next.trim() || next.length > 4096 || next === cursor?.cursor)) throw new Error();
      for (const post of posts) candidates.push(...candidate(network, post, from, now));
      const started = typeof cursor?.started === "string" ? cursor.started : ctx.now.toISOString();
      cursors[key] = next ? { cursor: next, since: new Date(from).toISOString(), started }
        : { since: new Date(Date.parse(started) - 600_000).toISOString() };
    } catch (error) {
      // The service's error body can echo a query or a key. Never copy it to a visible status.
      if (isSocialError(error) && error.kind === "rate_limited") throw new SocialError("rate_limited", "Search is waiting for the posting service's allowance.", error.retryAfter);
      throw new SocialError("refused", connect[network]);
    }
  }
  return { candidates, cursors };
}

function search<Id extends string>(id: Id, network: Platform, label: string, url: string) {
  return defineSource({
    id, label, needs: "company_account", showMissingWhenOff: true,
    covers: "Recent public posts matching your watch terms. Only links and matches are kept.",
    cannot: "Search uses the first connected company account available and sends each term to the service. Reading can count against a paid allowance.",
    terms: { url, read: "2026-12-21" },
    everyMinutes: 60, callsPerRun: 10, callsPerDay: 240,
    searches: ["word", "phrase", "hashtag"], searchesBack: false, sendsToAi: false, linksOnly: true, coverage: "post",
    async setupProblem(db) { return await connection(db, network) ? null : connect[network]; },
    read: (ctx, terms) => read(network, ctx, terms),
  });
}

export const postingX = search("posting_x", "x", "X search", "https://docs.zernio.com/changelog");
export const postingThreads = search("posting_threads", "threads", "Threads search", "https://docs.upload-post.com/api/threads-reads");
