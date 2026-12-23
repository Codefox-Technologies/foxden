import { APPVIEW } from "@/lib/social/networks/bluesky.server";
import { addressProblem } from "@/lib/watching/fetch";
import { candidateOfPost, collectable as collectPost } from "./sources/bluesky";
import { rightsForbidReuse } from "./sources/feed-parse";
import { candidateOfEntry, fetchFeed } from "./sources/feeds";
import { candidateOfHit } from "./sources/hacker-news";
import { candidateOfStatus, collectable as collectStatus } from "./sources/mastodon";
import { practiceListening } from "./sources/practice";
import { sourceGet } from "./sources/request";
import type { Candidate } from "./sources/types";

type Node<T> = T & { children?: Node<T>[] };
interface ThreadPost { post?: Parameters<typeof collectPost>[0]; replies?: ThreadPost[] }
type Comment = { id: string | number; created_at: string; html_url: string; body: string; user?: { id: number; login: string } };

export function threadReader(url: URL) {
  const { pathname, hostname, origin } = url;
  const hn = url.searchParams.get("id");
  if (hostname === "news.ycombinator.com" && pathname === "/item" && hn && /^\d+$/.test(hn)) {
    return { label: "Hacker News", source: "hacker_news", async read(now: Date) {
      type HN = Node<{ id: number; type: string; author?: string; text?: string; created_at_i: number }>;
      const result = await sourceGet("https://hn.algolia.com/api/v1/items/" + hn, { now, allow: ["https://hn.algolia.com"] });
      const root = result.json<HN>();
      if (String(root.id) !== hn) throw new Error();
      const found: Candidate[] = [];
      const todo = [...(root.children ?? [])];
      while (todo.length) {
        const c = todo.pop()!;
        if (c.type === "comment" && c.text && c.author) found.push(candidateOfHit({
          objectID: String(c.id), author: c.author, _tags: ["comment"], comment_text: c.text, created_at_i: c.created_at_i,
        }));
        todo.push(...(c.children ?? []));
      }
      return found;
    } };
  }
  const gh = /^\/([\w.-]+)\/([\w.-]+)\/(?:issues|pull)\/(\d+)\/?$/.exec(pathname);
  if (hostname === "github.com" && gh && ![gh[1], gh[2]].some(s => s === ".." || s === ".")) {
    return { label: "GitHub", source: "thread", async read(now: Date, since: Date) {
      const found: Candidate[] = [];
      for (let page = 1; page <= 5; page++) {
        const path = "/repos/" + gh[1] + "/" + gh[2] + "/issues/" + gh[3] + "/comments";
        const query = new URLSearchParams({ since: since.toISOString(), per_page: "100", page: String(page) });
        const res = await sourceGet("https://api.github.com" + path + "?" + query, {
          now, allow: ["https://api.github.com"], headers: { "user-agent": "Listening/1.0" },
        });
        const comments = res.json<Comment[]>();
        for (const comment of comments) {
          if (!comment.id || !comment.user || !comment.html_url.startsWith("https://github.com/")) continue;
          found.push({ remoteId: "github:" + comment.id, url: comment.html_url, words: comment.body, outlet: "GitHub",
            author: { handle: comment.user.login, key: "github:" + comment.user.id }, publishedAt: new Date(comment.created_at) });
        }
        if (!res.headers.link?.includes('rel="next"')) break;
        if (page === 5) throw new Error();
      }
      return found;
    } };
  }
  const blue = /^\/profile\/([a-zA-Z0-9._:-]+)\/post\/([a-zA-Z0-9._~-]+)\/?$/.exec(pathname);
  if (hostname === "bsky.app" && blue) {
    return { label: "Bluesky", source: "bluesky", async read(now: Date) {
      const uri = "at://" + blue[1] + "/app.bsky.feed.post/" + blue[2];
      const res = await sourceGet(APPVIEW + "/xrpc/app.bsky.feed.getPostThread?" + new URLSearchParams({ uri, depth: "6", parentHeight: "0" }), { now, allow: [APPVIEW] });
      const { thread } = res.json<{ thread: ThreadPost }>();
      if (!thread.post || !collectPost(thread.post)) throw new Error();
      const found: Candidate[] = [];
      const todo = [...(thread.replies ?? [])];
      while (todo.length) {
        const reply = todo.pop()!;
        if (reply.post && collectPost(reply.post)) found.push(candidateOfPost(reply.post));
        todo.push(...(reply.replies ?? []));
      }
      return found;
    } };
  }
  const mastodon = /^\/@[\w.-]+\/(\d+)\/?$/.exec(pathname);
  if (mastodon) {
    return { label: "Mastodon", source: "mastodon", async read(now: Date) {
      const res = await sourceGet(origin + "/api/v1/statuses/" + mastodon[1] + "/context", { now, allow: [origin] });
      const { descendants } = res.json<{ descendants: Parameters<typeof collectStatus>[0][] }>();
      return descendants.filter(s => s.visibility === "public" && collectStatus(s)).map(s => candidateOfStatus(s, hostname));
    } };
  }
  // An arbitrary address must itself serve a public feed. Never scrape the page or follow embedded requests.
  return { label: "Replies feed", source: "feeds", async read(now: Date) {
    const feed = await fetchFeed(url.href, now);
    if (feed.unchanged || !feed.feed || rightsForbidReuse(feed.feed.rights)) throw new Error();
    const { entries, title, language } = feed.feed;
    return entries.filter(e => !addressProblem(e.link) && e.link !== url.href).map(e => ({
      ...candidateOfEntry(e, { title, language }),
      // Comments can share a page and differ only by fragment. Keep their entry IDs distinct.
      urlKey: null,
    }));
  } };
}

export async function readReplies(url: URL, now: Date, since: Date) {
  const reader = threadReader(url);
  if (practiceListening()) return { source: reader.source, candidates: [] };
  const rows = await reader.read(now, since);
  return { source: reader.source, candidates: rows.filter(c => c.publishedAt && c.publishedAt >= since && c.publishedAt <= now) };
}
