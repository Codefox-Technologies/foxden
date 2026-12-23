import { eq } from "drizzle-orm";
import { z } from "zod";
import { listeningSources } from "@/lib/db/schema";
import { kindOfStatus, SocialError } from "@/lib/social/errors";
import { socialRequest, type SocialRequest } from "@/lib/social/http";
import { termText } from "../match";
import { urlKeyOf } from "../url-key";
import { retryAt } from "./request";
import { textOfHtml } from "./text";
import { defineSource, type Candidate, type Cursor } from "./types";
import { failedCursor } from "./window";
import { webAccess, type WebAccess } from "./web-providers";

const BRAVE = "https://api.search.brave.com";
const PERPLEXITY = "https://api.perplexity.ai";
const SETUP = "Choose a search service, save its key and confirm your plan allows storing results.";
const incomplete = () => new SocialError("transient", "The search service returned an incomplete answer.");

async function ask(request: SocialRequest, now: Date) {
  // A transport error can include the request URL, and an error body can quote the key or query.
  const res = await socialRequest(request).catch(() => {
    throw new SocialError("transient", "Could not reach the search service.");
  });
  const { status, headers } = res;
  // Brave reports separate windows in the same order in both headers.
  const remaining = headers["x-ratelimit-remaining"]?.split(",") ?? [];
  const resets = headers["x-ratelimit-reset"]?.split(",") ?? [];
  let waitUntil = headers["retry-after"] ? retryAt(headers, now) : undefined;
  remaining.forEach((value, i) => {
    if (value.trim() !== "0") return;
    const reset = retryAt({ "retry-after": resets[i]?.trim() ?? "" }, now);
    if (!waitUntil || reset > waitUntil) waitUntil = reset;
  });
  if (status === 429 || (status !== 200 && waitUntil)) {
    throw new SocialError("rate_limited", "The search service asked to slow down.", waitUntil ?? retryAt(headers, now));
  }
  if (status !== 200) throw new SocialError(kindOfStatus(status, { wrote: false }), "The search service refused the request.");
  return { body: res.json(), waitUntil };
}

const results = z.array(z.unknown());
const answer = z.object({ error: z.never().optional(), errors: z.never().optional() });
const brave = answer.extend({ web: z.object({ results }) });
const perplexity = answer.extend({ results });
const runs = answer.extend({ data: z.array(z.object({
  monitor_id: z.string(), status: z.string(), changes: results.nullish(),
})) });

async function search(access: WebAccess, term: string, query: string, now: Date) {
  if (access.provider === "brave") {
    const params = new URLSearchParams({ q: query, freshness: "pd", count: "20", text_decorations: "false" });
    const { body, waitUntil } = await ask({
      method: "GET", url: `${BRAVE}/res/v1/web/search?${params}`, allow: [BRAVE],
      headers: { "x-subscription-token": access.key },
    }, now);
    const parsed = brave.safeParse(body);
    if (!parsed.success) throw incomplete();
    return { rows: parsed.data.web.results, waitUntil, kind: "brave" as const };
  }

  const headers = { authorization: `Bearer ${access.key}` };
  // Only read an existing monitor. Never fall back to another billable search on failure.
  if (Object.hasOwn(access.monitors, term)) {
    const id = access.monitors[term]!;
    const { body, waitUntil } = await ask({
      method: "GET", url: `${PERPLEXITY}/v1/monitors/${encodeURIComponent(id)}/runs?limit=24`,
      allow: [PERPLEXITY], headers,
    }, now);
    const parsed = runs.safeParse(body);
    if (!parsed.success) throw incomplete();
    const successful = parsed.data.data.filter(run => run.monitor_id === id && run.status === "succeeded");
    if (parsed.data.data.length && !successful.length) throw incomplete();
    const rows = successful.flatMap(run => {
      if (!run.changes) throw incomplete();
      return run.changes;
    });
    return { rows, waitUntil, kind: "monitor" as const };
  }

  const { body, waitUntil } = await ask({
    method: "POST", url: `${PERPLEXITY}/search`, allow: [PERPLEXITY],
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ query, search_recency_filter: "day", max_results: 10 }),
  }, now);
  const parsed = perplexity.safeParse(body);
  if (!parsed.success) throw incomplete();
  return { rows: parsed.data.results, waitUntil, kind: "perplexity" as const };
}

const closed = [
  "reddit.com", "redd.it", "reddit.app.link", "redditmedia.com", "redditstatic.com", "redditinc.com",
  "x.com", "twitter.com", "t.co", "twimg.com", "linkedin.com", "lnkd.in", "licdn.com",
  "tiktok.com", "tiktokcdn.com", "tiktokv.com", "douyin.com", "kuaishou.com", "kwai.com",
  "instagram.com", "instagr.am", "facebook.com", "fb.com", "fb.watch", "threads.net", "threads.com",
  "snapchat.com", "snapchat.app.link", "musical.ly", "triller.co", "youtube.com", "youtu.be", "youtube-nocookie.com",
];

function publicLink(raw: string, key: string) {
  if (!/^https:\/\//i.test(raw) || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  const host = url.hostname.replace(/\.+$/, "");
  if (url.username || url.password || url.hash || closed.some(name => host === name || host.endsWith("." + name))) return null;
  // Do not retain signed or credential-bearing addresses. Only ordinary numeric article IDs need query strings.
  for (const [name, value] of url.searchParams) {
    if (!/^(id|p|article|story)$/i.test(name) || !/^\d+$/.test(value)) return null;
  }
  try {
    const decoded = decodeURIComponent(url.href);
    if (decoded.includes(key) || /\beyJ[\w-]+\.[\w-]+\.[\w-]*/.test(decoded)) return null;
    if (/[/?&;](?:[\w-]*token|password|secret|(?:api[_-]?)?key|sig(?:nature)?|auth|session(?:[_-]?id)?|reset(?:[_-]?password)?|invite|magic[_-]?link)[=/;?]/i.test(decoded)) return null;
  } catch {
    return null;
  }
  return url.href;
}

const optionalText = z.string().nullish();
const result = z.object({
  url: z.string().max(2048), title: optionalText, snippet: optionalText, description: optionalText, type: optionalText,
  page_age: optionalText, date: optionalText, last_updated: optionalText, published_at: optionalText, last_updated_at: optionalText,
});
const published = z.union([z.string().date(), z.string().datetime({ offset: true, local: true })]);

export const webSearch = defineSource({
  id: "web_search",
  label: "Web search",
  covers: "Recent public web results from Brave Search or Perplexity, including configured Perplexity monitors. Only links and match details are kept.",
  cannot: "Excludes closed networks and undated results. Search indexes and result limits can miss pages.",
  terms: { url: "https://www.perplexity.ai/en-GB/hub/legal/perplexity-api-terms-of-service-search", read: "2026-12-21" },
  needs: "setup", showMissingWhenOff: true, editor: "key",
  setupProblem: (_, row) => webAccess(row.credentialBox) ? null : SETUP,
  everyMinutes: 60, callsPerRun: 20, callsPerDay: 240,
  searches: ["word", "phrase", "domain", "hashtag", "handle"],
  searchesBack: false, coverage: "link", linksOnly: true, sendsToAi: false,
  async read(ctx, terms) {
    const candidates: Candidate[] = [];
    const cursors: Record<string, Cursor> = {};
    const failed = { asked: 0, failed: 0, last: null as string | null };
    for (const { key, term, cursor } of terms) {
      if (!ctx.call()) break;
      const [row] = await ctx.db.select({ box: listeningSources.credentialBox, isOn: listeningSources.isOn }).from(listeningSources).where(eq(listeningSources.id, "web_search"));
      if (!row?.isOn) break;
      const access = webAccess(row.box);
      if (!access) throw new SocialError("refused", SETUP);
      failed.asked++;
      let page;
      try {
        page = await search(access, term.v, termText(term), ctx.now);
      } catch (error) {
        if (!(error instanceof SocialError) || error.kind === "auth" || error.kind === "forbidden") throw error;
        if (error.kind === "rate_limited") return { candidates, cursors, failed, waitUntil: error.retryAfter };
        cursors[key] = failedCursor(cursor, error, ctx.now);
        failed.failed++;
        failed.last = error.detail;
        continue;
      }
      const { rows, kind, waitUntil } = page;
      for (const raw of rows) {
        const parsed = result.safeParse(raw);
        if (!parsed.success) continue;
        const item = parsed.data;
        if (kind === "monitor" && item.type !== "search_result") continue;
        const date = kind === "brave" ? item.page_age : kind === "monitor" ? item.published_at ?? item.last_updated_at : item.date ?? item.last_updated;
        if (!date || !published.safeParse(date).success) continue;
        // Recheck the whole day for late indexing and calendar dates. Intake deduplicates by URL.
        const publishedAt = new Date(date.includes("T") && !/(Z|[+-]\d\d:?\d\d)$/.test(date) ? date + "Z" : date);
        if (!(+publishedAt >= +ctx.now - 86_400_000 && +publishedAt <= +ctx.now)) continue;
        const url = publicLink(item.url, access.key);
        if (!url) continue;
        const urlKey = urlKeyOf(url)!;
        candidates.push({
          remoteId: urlKey, urlKey, url, links: [url], publishedAt,
          title: textOfHtml(item.title).text, words: textOfHtml(kind === "brave" ? item.description : item.snippet).text,
        });
      }
      cursors[key] = { since: ctx.now.toISOString() };
      if (waitUntil) return { candidates, cursors, failed, waitUntil };
    }
    return { candidates, cursors, failed };
  },
});
