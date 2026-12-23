/** The reader checks the actual feed, permission and network destination. */
export const FEED_FORMATS = {
  feed: "RSS or Atom feed",
  discourse: "Discourse forum",
  dev: "DEV articles",
  lobsters: "Lobsters links",
  launches: "Show HN launches",
};
export type FeedFormat = keyof typeof FEED_FORMATS;
export const PUBLIC_FEEDS = {
  dev: "https://dev.to/feed",
  lobsters: "https://lobste.rs/rss",
  launches: "https://hnrss.org/show",
};

export function feedAddress(raw: unknown, format: unknown = "feed"): string | null {
  if (typeof raw !== "string" || typeof format !== "string" || !Object.hasOwn(FEED_FORMATS, format)) return null;
  if (format === "feed") return raw.trim();
  if (Object.hasOwn(PUBLIC_FEEDS, format)) return PUBLIC_FEEDS[format as keyof typeof PUBLIC_FEEDS];
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
    url.pathname = url.pathname.replace(/\/+$/, "") + "/latest.rss";
    return url.href;
  } catch {
    return null;
  }
}
