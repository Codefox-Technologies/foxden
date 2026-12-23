import { and, asc, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { socialAccounts } from "@/lib/db/schema";
import { credentialsOf, saveCredentials } from "@/lib/social/accounts";
import { socialRequest, type SocialResponse } from "@/lib/social/http";
import { APPVIEW, authed, type BlueskyCredentials, type CredentialCtx } from "@/lib/social/networks/bluesky.server";
import { failureOf, sourceGet } from "./request";
import { cursorAfter, failedCursor, stopsTheRun, windowFor } from "./window";
import { SOURCES_COPY } from "./words";
import { defineSource } from "./types";
import type { Candidate, Cursor, ReadCtx, TermQuery } from "./types";

/**
 * Searched through the company's connected Bluesky account. Without it, only the first page from Bluesky's other
 * host, which Bluesky sometimes turns off for apps not signed in. A post kept out of search (`!no-unauthenticated`)
 * is never collected, and one later redacted or deleted loses its words at the next recheck.
 */

/** Answers search's first page to an app not signed in. */
export const SEARCH_HOST = "https://api.bsky.app";
const PAGES_PER_TERM = 3;
const FIRST_LOOK_MS = 3 * 86_400_000;
const GET_POSTS_MAX = 25;
/** An answer of three pages of 100 posts fits well under this. */
const ANSWER_BYTES = 2_000_000;
/** Its author asked not to be shown to people not signed in, or it was taken down. */
export const KEPT_OUT = new Set(["!no-unauthenticated", "!takedown", "!suspend"]);

interface Facet {
  index?: { byteStart: number; byteEnd: number };
  features?: Array<{ $type?: string; uri?: string; did?: string; tag?: string }>;
}
interface PostView {
  uri: string;
  cid?: string;
  author: { did: string; handle: string; displayName?: string; labels?: Array<{ val: string }> };
  record?: { text?: string; createdAt?: string; langs?: string[]; facets?: Facet[] };
  indexedAt?: string;
  likeCount?: number;
  repostCount?: number;
  replyCount?: number;
  quoteCount?: number;
  labels?: Array<{ val: string }>;
}

const labelsOf = (p: PostView) => [...(p.labels ?? []), ...(p.author.labels ?? [])].map((l) => l.val);

export const collectable = (p: PostView): boolean => !labelsOf(p).some((l) => KEPT_OUT.has(l));

function facetsOf(text: string, facets: readonly Facet[] = []) {
  const bytes = new TextEncoder().encode(text);
  const links: string[] = [];
  const mentions: Array<{ handle: string | null; did: string }> = [];
  const tags: string[] = [];
  for (const f of facets) {
    for (const feature of f.features ?? []) {
      if (feature.$type === "app.bsky.richtext.facet#link" && feature.uri) links.push(feature.uri);
      if (feature.$type === "app.bsky.richtext.facet#tag" && feature.tag) tags.push(feature.tag);
      if (feature.$type === "app.bsky.richtext.facet#mention" && feature.did) {
        const covered = f.index ? new TextDecoder().decode(bytes.slice(f.index.byteStart, f.index.byteEnd)) : "";
        mentions.push({ handle: covered.startsWith("@") ? covered.slice(1) : null, did: feature.did });
      }
    }
  }
  return { links, mentions, tags };
}

export function candidateOfPost(p: PostView): Candidate {
  const text = p.record?.text ?? "";
  const rkey = p.uri.split("/").pop() ?? "";
  const { links, mentions, tags } = facetsOf(text, p.record?.facets);
  return {
    remoteId: p.uri,
    // The DID, not the handle: a handle can change, and the address must still lead to the post.
    url: `https://bsky.app/profile/${p.author.did}/post/${rkey}`,
    network: "bluesky",
    words: text || null,
    lang: p.record?.langs?.[0] ?? null,
    author: { name: p.author.displayName?.trim() || p.author.handle, handle: `@${p.author.handle}`, url: `https://bsky.app/profile/${p.author.handle}`, key: `bluesky:${p.author.did}` },
    publishedAt: p.record?.createdAt ? new Date(p.record.createdAt) : p.indexedAt ? new Date(p.indexedAt) : null,
    reach: { likes: p.likeCount ?? 0, reposts: p.repostCount ?? 0, replies: p.replyCount ?? 0, quotes: p.quoteCount ?? 0 },
    links,
    mentions: mentions.map((m) => ({ handle: m.handle, acct: null, did: m.did })),
    tags,
    labels: labelsOf(p),
  };
}

export function searchOf(q: TermQuery): string {
  const v = q.term.v;
  if (q.term.t === "phrase") return `"${v}"`;
  if (q.term.t === "hashtag") return `#${v.replace(/^#/, "")}`;
  if (q.term.t === "handle") return `@${v.replace(/^@/, "")}`;
  return v;
}

/** The company's Bluesky account signed in directly, with its session, or null (none, or one through a posting service or the practice network). */
export async function companySession(ctx: { db: DbOrTx }): Promise<CredentialCtx<BlueskyCredentials> | null> {
  const [row] = await ctx.db
    .select()
    .from(socialAccounts)
    .where(and(eq(socialAccounts.network, "bluesky"), isNull(socialAccounts.ownerId), eq(socialAccounts.state, "connected"), eq(socialAccounts.route, "direct")))
    .orderBy(asc(socialAccounts.connectedAt), asc(socialAccounts.id))
    .limit(1);
  const creds = row ? credentialsOf<BlueskyCredentials>(row) : null;
  if (!row || !creds?.pds || !creds.accessJwt) return null;
  return { creds, save: (c) => saveCredentials(ctx.db, row.id, c) };
}

async function search(ctx: ReadCtx, session: CredentialCtx<BlueskyCredentials> | null, params: URLSearchParams): Promise<{ posts: PostView[]; cursor?: string }> {
  let res: SocialResponse;
  if (session) {
    res = await authed(session, (access) => socialRequest({ method: "GET", url: `${session.creds.pds}/xrpc/app.bsky.feed.searchPosts?${params}`, headers: { authorization: `Bearer ${access}` }, maxBytes: ANSWER_BYTES }));
    if (res.status !== 200) throw failureOf(res, ctx.now);
  } else res = await sourceGet(`${SEARCH_HOST}/xrpc/app.bsky.feed.searchPosts?${params}`, { allow: [SEARCH_HOST], now: ctx.now, maxBytes: ANSWER_BYTES });
  return res.json<{ posts?: PostView[]; cursor?: string }>() as { posts: PostView[]; cursor?: string };
}

/**
 * Bluesky's search answers a basic profile without the count, so it takes a request per 25 authors, each counted
 * against the run's calls. It is extra: a failure leaves those authors without it and the read goes on.
 */
async function withFollowers(ctx: ReadCtx, session: CredentialCtx<BlueskyCredentials> | null, candidates: Candidate[]): Promise<void> {
  const didOf = (c: Candidate) => (c.author?.key?.startsWith("bluesky:") ? c.author.key.slice("bluesky:".length) : null);
  const all = [...new Set(candidates.map(didOf).filter((d): d is string => !!d))];
  for (let i = 0; i < all.length; i += GET_POSTS_MAX) {
    if (!ctx.call()) return;
    await followersOf(ctx, session, candidates, all.slice(i, i + GET_POSTS_MAX), didOf);
  }
}

async function followersOf(ctx: ReadCtx, session: CredentialCtx<BlueskyCredentials> | null, candidates: Candidate[], dids: string[], didOf: (c: Candidate) => string | null): Promise<void> {
  const params = new URLSearchParams();
  for (const d of dids) params.append("actors", d);
  try {
    let res: SocialResponse;
    if (session) {
      res = await authed(session, (access) => socialRequest({ method: "GET", url: `${session.creds.pds}/xrpc/app.bsky.actor.getProfiles?${params}`, headers: { authorization: `Bearer ${access}` }, maxBytes: ANSWER_BYTES }));
      if (res.status !== 200) return;
    } else res = await sourceGet(`${SEARCH_HOST}/xrpc/app.bsky.actor.getProfiles?${params}`, { allow: [SEARCH_HOST], now: ctx.now, maxBytes: ANSWER_BYTES });
    const profiles = res.json<{ profiles?: Array<{ did?: string; followersCount?: number }> }>().profiles ?? [];
    const followers = new Map(profiles.filter((p) => typeof p.did === "string" && typeof p.followersCount === "number").map((p) => [p.did!, p.followersCount!]));
    for (const c of candidates) {
      const n = followers.get(didOf(c) ?? "");
      if (n !== undefined) c.reach = { ...(c.reach ?? {}), followers: n };
    }
  } catch {
  }
}

export const bluesky = defineSource({
  id: "bluesky",
  label: "Bluesky",
  covers: "Public posts on Bluesky that its search finds, from the last few days onward.",
  cannot: "Posts Bluesky's search leaves out, and accounts that asked not to be shown to people who are not signed in.",
  terms: { url: "https://bsky.network/docs/developer-guidelines", read: "2026-12-04" },
  everyMinutes: 15,
  callsPerRun: 90,
  searches: ["word", "phrase", "hashtag", "domain", "handle"],
  searchesBack: true,
  replyNetwork: "bluesky",
  watches: (_db, terms, hasAccounts) => hasAccounts || terms.length > 0,
  async note(db) {
    const [account] = await db.select({ route: socialAccounts.route }).from(socialAccounts)
      .where(and(eq(socialAccounts.network, "bluesky"), isNull(socialAccounts.ownerId), eq(socialAccounts.state, "connected")))
      .orderBy(asc(socialAccounts.connectedAt), asc(socialAccounts.id)).limit(1);
    if (account?.route === "fake") return null;
    return (await companySession({ db })) ? null : SOURCES_COPY.blueskyNoAccount;
  },
  needs: "company_account",
  sendsToAi: true,
  async read(ctx, terms) {
    const session = await companySession(ctx);
    const candidates: Candidate[] = [];
    const cursors: Record<string, Cursor> = {};
    let asked = 0;
    let failed = 0;
    let last: string | null = null;
    for (const q of terms) {
      if (!ctx.call()) break;
      asked++;
      const w = windowFor(q.cursor, ctx.now.getTime() - FIRST_LOOK_MS);
      const times: number[] = [];
      let page: string | undefined;
      let full = false;
      try {
        // Not signed in, Bluesky answers the first page only.
        for (let n = 0; ; n++) {
          const params = new URLSearchParams({ q: searchOf(q), sort: "latest", since: new Date(w.from).toISOString(), limit: "100", ...(w.before !== null ? { until: new Date(w.before).toISOString() } : {}), ...(page ? { cursor: page } : {}) });
          const found = await search(ctx, session, params);
          for (const p of found.posts ?? []) {
            const at = Date.parse(p.indexedAt ?? p.record?.createdAt ?? "");
            if (Number.isFinite(at)) times.push(at);
            if (collectable(p)) candidates.push(candidateOfPost(p));
          }
          page = found.cursor;
          full = !!page && (found.posts ?? []).length >= 100;
          if (!full || !session || n >= PAGES_PER_TERM - 1 || !ctx.call()) break;
        }
        cursors[q.key] = cursorAfter(q.cursor, w, { newest: times.length ? Math.max(...times) : null, oldest: times.length ? Math.min(...times) : null }, full && !!session, (ms) => new Date(ms).toISOString());
      } catch (err) {
        if (stopsTheRun(err)) throw err;
        failed++;
        cursors[q.key] = failedCursor(q.cursor, err, ctx.now);
        last = String(cursors[q.key]!.error);
      }
    }
    await withFollowers(ctx, session, candidates);
    return { candidates, cursors, failed: { asked, failed, last } };
  },
  async tryBack(ctx, terms) {
    const session = await companySession(ctx);
    const out: Candidate[] = [];
    for (const q of terms) {
      if (!ctx.call()) continue;
      const params = new URLSearchParams({ q: searchOf(q), sort: "latest", since: new Date(ctx.now.getTime() - 7 * 86_400_000).toISOString(), limit: "20" });
      out.push(...((await search(ctx, session, params)).posts ?? []).filter(collectable).map(candidateOfPost));
    }
    return out;
  },
  async gone(ctx, remoteIds) {
    const gone = new Set<string>();
    const asked: string[] = remoteIds.filter((u) => !u.startsWith("at://"));
    const uris = remoteIds.filter((u) => u.startsWith("at://"));
    for (let i = 0; i < uris.length; i += GET_POSTS_MAX) {
      if (!ctx.call()) break;
      const batch = uris.slice(i, i + GET_POSTS_MAX);
      const params = new URLSearchParams();
      for (const u of batch) params.append("uris", u);
      let posts: PostView[];
      try {
        posts = (await sourceGet(`${APPVIEW}/xrpc/app.bsky.feed.getPosts?${params}`, { allow: [APPVIEW], now: ctx.now })).json<{ posts?: PostView[] }>().posts ?? [];
      } catch (err) {
        if (stopsTheRun(err)) break;
        throw err;
      }
      const byUri = new Map(posts.map((p) => [p.uri, p]));
      // Missing from the answer: deleted. Present with a takedown or a suspension: redacted.
      for (const u of batch) {
        const p = byUri.get(u);
        if (!p || !collectable(p)) gone.add(u);
        asked.push(u);
      }
    }
    return { gone, asked };
  },
});

