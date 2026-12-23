import { getDb } from "@/lib/db/client";
import { clientIp } from "@/lib/auth/request-guard";
import { readerMayView } from "@/lib/campaigns/reader";
import { tokenOf } from "@/lib/campaigns/tokens";
import { webCopyFor } from "@/lib/campaigns/web-copy";
import { webCopyHeaders } from "@/lib/campaigns/web-copy-headers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";


/**
 * As it was sent to them but for the open pixel and the line itself, under a policy that runs nothing. Opening
 * it records nothing. `/v/preview` is the stand-in a preview and a test link to.
 */
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  // The same headers the proxy gives every `/v/` address (`webCopyHeaders`), never cached.
  const READER = { ...webCopyHeaders(token), "cache-control": "no-store" };
  if (!readerMayView(clientIp(req) ?? "unknown")) {
    return new Response("This page was opened many times from here in the last minute. Wait a minute, then open the link again.", {
      status: 429,
      headers: { ...READER, "content-type": "text/plain; charset=utf-8", "retry-after": "60" },
    });
  }
  const copy = await webCopyFor(getDb(), tokenOf(token));
  if (!copy) return new Response(null, { status: 303, headers: { ...READER, location: new URL("/v/gone", req.url).toString() } });
  return new Response(copy.html, { status: 200, headers: { ...READER, "content-type": "text/html; charset=utf-8" } });
}
