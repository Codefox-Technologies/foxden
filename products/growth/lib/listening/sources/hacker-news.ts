import { urlKeyOf } from "../url-key";
import { sourceGet } from "./request";
import { cursorAfter, failedCursor, stopsTheRun, windowFor } from "./window";
import { textOfHtml } from "./text";
import { defineSource } from "./types";
import type { Candidate, Cursor, ReadCtx, TermQuery } from "./types";

/**
 * Read only through the two published APIs, never a page. Hacker News has no write API, so nothing is ever answered
 * from here.
 */

const ALGOLIA = "https://hn.algolia.com";
const FIREBASE = "https://hacker-news.firebaseio.com";
const ITEM = (id: string) => `https://news.ycombinator.com/item?id=${encodeURIComponent(id)}`;
const USER = (name: string) => `https://news.ycombinator.com/user?id=${encodeURIComponent(name)}`;
const DAY_S = 86_400;
const PER_PAGE = 200;
const PAGES_PER_TERM = 3;
const FIRST_LOOK_S = DAY_S;

interface Hit {
  objectID: string;
  created_at_i: number;
  title?: string | null;
  url?: string | null;
  author?: string | null;
  points?: number | null;
  num_comments?: number | null;
  story_title?: string | null;
  comment_text?: string | null;
  story_text?: string | null;
  _tags?: string[];
}

export function queryOf(q: TermQuery): string | null {
  if (q.term.t === "phrase") return `"${q.term.v}"`;
  if (q.term.t === "word" || q.term.t === "domain") return q.term.v;
  return null;
}

export function candidateOfHit(h: Hit): Candidate {
  const story = !h._tags?.includes("comment");
  const body = textOfHtml(story ? h.story_text : h.comment_text);
  const link = story && h.url && /^https?:\/\//i.test(h.url) ? h.url : null;
  const author = h.author?.trim() || null;
  return {
    remoteId: h.objectID,
    url: ITEM(h.objectID),
    urlKey: link ? urlKeyOf(link) : null,
    title: (story ? h.title : h.story_title) ?? null,
    words: body.text || null,
    links: [...(link ? [link] : []), ...body.links],
    author: author ? { name: author, handle: author, url: USER(author), key: `hacker_news:${author}` } : null,
    publishedAt: new Date(h.created_at_i * 1000),
    reach: story ? { points: h.points ?? 0, comments: h.num_comments ?? 0 } : h.points != null ? { points: h.points } : null,
  };
}

async function search(ctx: ReadCtx, query: string, sinceS: number, perPage: number, opts: { beforeS?: number | null; page?: number } = {}): Promise<Hit[]> {
  const filters = [`created_at_i>${sinceS}`, ...(opts.beforeS ? [`created_at_i<${opts.beforeS}`] : [])].join(",");
  const params = new URLSearchParams({ query, tags: "(story,comment)", numericFilters: filters, hitsPerPage: String(perPage), ...(opts.page ? { page: String(opts.page) } : {}) });
  const res = await sourceGet(`${ALGOLIA}/api/v1/search_by_date?${params}`, { allow: [ALGOLIA], now: ctx.now });
  return res.json<{ hits?: Hit[] }>().hits ?? [];
}

const nowS = (ctx: ReadCtx) => Math.floor(ctx.now.getTime() / 1000);

export const hackerNews = defineSource({
  id: "hacker_news",
  label: "Hacker News",
  covers: "Stories and comments on Hacker News.",
  cannot: "Nothing on Hacker News is hidden from it, but it reads within about 15 minutes, not at once.",
  terms: { url: "https://github.com/HackerNews/API", read: "2026-12-04" },
  everyMinutes: 15,
  callsPerRun: 120,
  searches: ["word", "phrase", "domain"],
  searchesBack: true,
  coverage: "story",
  needs: "nothing",
  sendsToAi: true,
  async read(ctx, terms) {
    const candidates: Candidate[] = [];
    const cursors: Record<string, Cursor> = {};
    let asked = 0;
    let failed = 0;
    let last: string | null = null;
    for (const q of terms) {
      const query = queryOf(q);
      if (!query) continue;
      if (!ctx.call()) break;
      asked++;
      const w = windowFor(q.cursor, ctx.now.getTime() - FIRST_LOOK_S * 1000);
      const sinceS = Math.floor(w.from / 1000);
      const beforeS = w.before === null ? null : Math.floor(w.before / 1000);
      try {
        const hits: Hit[] = [];
        let page = 0;
        let full = false;
        // Still full after three pages: the gap is read next time, below the oldest seen.
        for (;;) {
          const got = await search(ctx, query, sinceS, PER_PAGE, { beforeS, page });
          hits.push(...got);
          full = got.length >= PER_PAGE;
          if (!full || page >= PAGES_PER_TERM - 1 || !ctx.call()) break;
          page++;
        }
        candidates.push(...hits.map(candidateOfHit));
        const times = hits.map((h) => h.created_at_i * 1000);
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
  async tryBack(ctx, terms) {
    const out: Candidate[] = [];
    for (const q of terms) {
      const query = queryOf(q);
      if (!query || !ctx.call()) continue;
      out.push(...(await search(ctx, query, nowS(ctx) - 7 * DAY_S, 20)).map(candidateOfHit));
    }
    return out;
  },
  async gone(ctx, remoteIds) {
    const gone = new Set<string>();
    const asked: string[] = [];
    for (const id of remoteIds) {
      if (!/^\d+$/.test(id)) {
        asked.push(id);
        continue;
      }
      if (!ctx.call()) break;
      const res = await sourceGet(`${FIREBASE}/v0/item/${id}.json`, { allow: [FIREBASE], now: ctx.now });
      const item = res.json<{ deleted?: boolean; dead?: boolean } | null>();
      if (!item || item.deleted || item.dead) gone.add(id);
      asked.push(id);
    }
    return { gone, asked };
  },
});
