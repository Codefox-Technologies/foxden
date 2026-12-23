import { kindOfStatus, SocialError } from "@/lib/social/errors";
import { socialRequest } from "@/lib/social/http";
import { linkedinSlug } from "../identity";
import { urlKeyOf } from "../url-key";
import type { DataAccess, Search, Site } from "./data-settings";
import { retryAt } from "./request";
import { textOfHtml } from "./text";
import type { Candidate } from "./types";

type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const str = (v: unknown) => typeof v === "string" ? v.trim() : "";
const incomplete = () => new SocialError("transient", "The data provider returned an incomplete answer.");
const origins = { socialcrawl: "https://www.socialcrawl.dev", scrapecreators: "https://api.scrapecreators.com" };

async function get(access: DataAccess, path: string, params: Record<string, string>, now: Date) {
  const origin = origins[access.provider];
  const response = await socialRequest({
    // Even the first Trustpilot page is built as a provider task and can take most of a minute.
    ...(path === "trustpilot/reviews" ? { timeoutMs: 55_000 } : {}),
    method: "GET", allow: [origin], headers: { "x-api-key": access.key },
    url: origin + "/v1/" + path + "?" + new URLSearchParams(params),
  }).catch(() => { throw new SocialError("transient", "Could not reach the data provider."); });
  const { status, headers } = response;
  if (status === 429) throw new SocialError("rate_limited", "The data provider asked to slow down.", retryAt(headers, now));
  if (status !== 200) throw new SocialError(kindOfStatus(status, { wrote: false }), "The data provider refused the request. Check the key, credits and selected sources.");
  // A response or transport error can quote a credential or a private watch term.
  const body = row(response.json());
  if (body.success !== true || body.error) throw incomplete();
  return access.provider === "socialcrawl" ? row(body.data) : body;
}

const hosts: Record<Site | Search, string[]> = {
  reddit: ["reddit.com"], reddit_comments: ["reddit.com"], linkedin: ["linkedin.com"],
  twitter: ["x.com", "twitter.com"], tiktok: ["tiktok.com"],
  trustpilot: ["trustpilot.com"], g2: ["g2.com"], google: ["google.com", "google.co.uk", "maps.app.goo.gl"],
  play: ["play.google.com"], apple: ["apps.apple.com"],
};

function link(raw: string, site: Site | Search, key: string): string | null {
  if (raw.length > 2000 || !/^https:\/\//i.test(raw) || !URL.canParse(raw)) return null;
  const u = new URL(raw);
  if (u.username || u.password || u.port || !hosts[site].some(h => u.hostname === h || u.hostname.endsWith("." + h))) return null;
  u.hash = "";
  for (const k of [...u.searchParams.keys()]) {
    if (!["google", "play", "apple"].includes(site) || !["id", "reviewId", "reviewid", "cid", "placeid", "hl"].includes(k)) u.searchParams.delete(k);
  }
  try {
    const decoded = decodeURIComponent(u.href);
    if (decoded.includes(key) || /[/?&;](?:token|auth|secret|api[_-]?key|session|signature)[=/]/i.test(decoded)) return null;
  } catch { return null; }
  return u.href;
}

function profileHandle(site: Site | Search, url: string, author: Row) {
  const path = new URL(url).pathname;
  if (site === "twitter") return /^\/(?!i\/)([\w]{1,15})\/status\/\d+/.exec(path)?.[1];
  if (site === "tiktok") return /^\/@([\w.-]+)\/video\//.exec(path)?.[1];
  if (site === "linkedin") return linkedinSlug(str(author.url));
}

function isDeleted(item: Row, words: string) {
  return [str(item.author), str(row(item.author).username), words].some(v => v === "[deleted]" || v === "[removed]");
}

function candidate(site: Site | Search, key: string, now: Date, item: Row, listing?: string, computed?: unknown): Candidate[] {
  const flags = row(item.flags);
  const ext = row(item.ext);
  if (flags.deleted || ext.author_private || item.deleted || item.removed || item.private || item.indexable === false ||
      item.visibility === "private" || item.visibility === "direct" || item.removed_by_category) return [];
  const legacy = row(item.legacy);
  const stamp = item.published_at ?? item.created_utc ?? item.create_time ?? item.datePublished ?? legacy.created_at;
  const time = String(stamp);
  const ms = /^\d{10}(?:\.\d+)?$/.test(time) ? Number(time) * 1000 : /^\d{13}$/.test(time) ? Number(time) : Date.parse(time);
  if (!(ms <= +now && ms >= +now - (listing ? 7 : 1) * 86_400_000)) return [];
  const id = str(item.id) || str(item.rest_id) || str(item.aweme_id);
  const permalink = str(item.permalink);
  const address = permalink.startsWith("/r/") ? "https://www.reddit.com" + permalink : str(item.url);
  // Some review services return a listing and a review ID without an individual permalink.
  let url = link(address, site, key);
  if (!url && listing && /^[\w-]{1,250}$/.test(id) && !id.includes(key)) {
    if (site === "play") url = "https://play.google.com/store/apps/details?id=" + listing + "&reviewId=" + id;
    if (site === "apple") url = "https://apps.apple.com/app/id" + listing + "?see-all=reviews";
    if (site === "google") url = "https://www.google.com/maps/place/?q=place_id:" + listing;
    if (site === "trustpilot") url = "https://www.trustpilot.com/reviews/" + id;
    if (site === "g2") url = "https://www.g2.com/products/" + listing + "/reviews";
  }
  if (!url || url.includes(key) || id.includes(key)) return [];
  const title = str(item.title) || str(ext.title);
  const words = str(row(item.content).text) || str(item.text) || str(item.body) || str(item.selftext) ||
    str(ext.selftext) || str(item.description) || str(item.desc) || str(legacy.full_text);
  if (!words && !title) return [];
  const content = textOfHtml(words);
  const network = site === "reddit_comments" ? "reddit" : site === "twitter" ? "x" : site === "google" ? "google_business" : site;
  const author = row(item.author);
  if (isDeleted(item, words)) return [];
  const authorId = str(item.author_fullname) || str(ext.author_id) || str(row(ext.google).author_id) ||
    str(author.id) || str(author.uid) || str(legacy.user_id_str);
  const handle = (str(author.username) || str(author.unique_id) || str(item.author) || profileHandle(site, url, author) || "")
    .replace(/^@/, "").toLowerCase();
  const lang = [item.language, item.desc_language, ext.content_language, legacy.lang, row(computed).language]
    .map(str).find(v => /^[a-z]{2,3}([_-][a-z0-9]+)*$/i.test(v) && !/^und([_-]|$)/i.test(v));
  const urlKey = urlKeyOf(url)!;
  // A listing link alone is not a review identity. Never let a provider choose another source's native ID.
  const review = listing && id ? [site, listing, id].join(":") : null;
  const xId = site === "twitter" ? new URL(url).pathname.match(/\/status\/(\d+)/)?.[1] : null;
  return [{
    remoteId: xId ?? review ?? urlKey, network: xId ? "x" : null, url, urlKey: review ? null : urlKey, links: [url, ...content.links], publishedAt: new Date(ms),
    title: textOfHtml(title).text, words: content.text, lang: lang ?? null,
    author: handle ? { handle, key: network + ":" + handle } : null,
    forgottenAs: authorId ? network + ":" + authorId : null,
  }];
}

function items(value: unknown): Row[] {
  if (!Array.isArray(value)) throw incomplete();
  return value.map(row);
}

export async function searchNetwork(access: DataAccess, site: Search, query: string, now: Date) {
  if (access.provider === "socialcrawl") {
    const comments = site === "reddit_comments";
    const data = comments
      ? await get(access, "reddit/search/comments", { query, sort: "new" }, now)
      : await get(access, "search/multi", { query, platforms: site, since: new Date(+now - 86_400_000).toISOString() }, now);
    if (!comments && row(row(data.sources)[site]).status === "failed") throw incomplete();
    return items(data.items).flatMap(r => {
      if (!comments && r.platform !== site) return [];
      return candidate(site, access.key, now, row(comments ? r.comment : r.post), undefined, r.computed);
    });
  }
  const ask = (path: string, params: Record<string, string>) => get(access, path, { query, ...params }, now);
  const data = site === "linkedin" ? await ask("linkedin/search/posts", { date_posted: "last-day" })
    : site === "twitter" ? await ask("twitter/search/posts", {})
    : site === "tiktok" ? await ask("tiktok/search/keyword", { sort_by: "date-posted" })
    : await ask("reddit/search", { filter: site === "reddit" ? "posts" : "comments", sort: "new", timeframe: "day" });
  const rows = site === "reddit_comments" ? data.comments : site === "tiktok" ? data.search_item_list : data.posts;
  return items(rows).flatMap(r => candidate(site, access.key, now, site === "tiktok" && r.aweme_info ? row(r.aweme_info) : r));
}

export async function readReviews(access: DataAccess, site: Site, id: string, now: Date) {
  const ask = (path: string, params: Record<string, string>) => get(access, path, params, now);
  const data = site === "trustpilot" ? await ask("trustpilot/reviews", { domain: id, depth: "20", sort: "recency" })
    : site === "g2" ? await ask("g2/reviews", { id, sort: "most-recent" })
    : site === "google" ? await ask("google/business/reviews", { place_id: id, depth: "20", sort: "newest" })
    : site === "play" ? await ask("google_play/app-reviews", { app_id: id, sort_by: "newest" })
    : await ask("app_store/app-reviews", { app_id: id, sort_by: "most_recent" });
  return items(data.items).flatMap(r => candidate(site, access.key, now, row(r.review), id, r.computed));
}
