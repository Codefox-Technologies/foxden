import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { clientIp } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { archiveHeaders } from "@/lib/emails/archive-headers";
import { archivePage } from "@/lib/emails/archive-render";
import { ARCHIVE_GONE } from "@/lib/emails/words";
import { noticeResponse, SITE_LIMITS } from "@/lib/pages/serve";
import { TOO_MANY } from "@/lib/pages/words";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Drawn from its frozen design with no reader, under a policy that runs nothing; `noindex` until its archive
 * lets search engines in. Nothing is written.
 */
export async function GET(req: Request, { params }: { params: Promise<{ slug: string; entry: string }> }): Promise<Response> {
  const { slug, entry } = await params;
  if (!rateLimitInfo("growth-site-serve", clientIp(req) ?? "unknown", SITE_LIMITS.serve).ok) return noticeResponse(req, TOO_MANY, 429);
  const page = await archivePage(getDb(), slug, entry);
  if (!page) return noticeResponse(req, { title: ARCHIVE_GONE.title, body: ARCHIVE_GONE.description }, 404);
  return new Response(page.html, { status: 200, headers: { ...archiveHeaders("entry", page.searchEngines), "content-type": "text/html; charset=utf-8" } });
}
