import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { clientIp } from "@/lib/auth/request-guard";
import { companyName } from "@/lib/company/name";
import { getDb } from "@/lib/db/client";
import { archiveHeaders } from "@/lib/emails/archive-headers";
import { archiveFeed } from "@/lib/emails/archive-render";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** A feed reader polls, so a fifth of a page's limit. */
export const FEED_LIMIT = { max: 120, windowMs: 60_000 } as const;

export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
  const { slug } = await params;
  if (!rateLimitInfo("growth-archive-feed", clientIp(req) ?? "unknown", FEED_LIMIT).ok) return new Response(null, { status: 429, headers: { "retry-after": "60" } });
  const db = getDb();
  const feed = await archiveFeed(db, slug, await companyName(db));
  if (!feed) return new Response("Not found", { status: 404, headers: { ...archiveHeaders("feed", false), "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  const cache = { ...archiveHeaders("feed", feed.searchEngines), etag: feed.etag, "cache-control": "public, max-age=300", ...(feed.lastModified ? { "last-modified": feed.lastModified.toUTCString() } : {}) };
  const since = req.headers.get("if-modified-since");
  const fresh = req.headers.get("if-none-match") === feed.etag || (!req.headers.has("if-none-match") && since && feed.lastModified && Math.floor(feed.lastModified.getTime() / 1000) <= Math.floor(Date.parse(since) / 1000));
  if (fresh) return new Response(null, { status: 304, headers: cache });
  return new Response(feed.body, { status: 200, headers: { ...cache, "content-type": "application/rss+xml; charset=utf-8" } });
}
