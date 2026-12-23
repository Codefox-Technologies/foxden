import { NextResponse, type NextRequest } from "next/server";
import { REQUEST_PATH_HEADER, requestPathOf } from "@codefox/shared/auth/return-path.ts";
import { pageDomainRequest } from "@/lib/pages/host";
import { publicPathOf } from "@/lib/public/paths";

/**
 * The order matters.
 * 0. Revenue's collector (`POST /w/<site id>`), on any host.
 * 1. A company's own web address (`lib/pages/host.ts`), whatever the path: nothing of Growth's app is
 * served there, its `/_next/` files included.
 * 1b. On Growth's own address, the framework's own files (`/_next/`) pass straight through.
 * 2. Every `/api/` request passes unchanged: a route answers for itself (401, never a redirect). Only a
 * broken escape is answered here, 400, since the framework would fail it with a server error.
 * 3. A public address (`lib/public/paths.ts`) may be answered first by its entry, or get its own headers.
 * 4. Everything else tells the page guard which path it was for: `set`, never `append`, so a value the
 * browser sent is overwritten.
 */
export async function proxy(req: NextRequest): Promise<NextResponse> {
  // Before anything else and on any host, so a burst of events never queues behind the app's routing.
  const collect = req.method === "POST" ? COLLECT.exec(req.nextUrl.pathname) : null;
  if (collect) {
    const { revenueW } = await import("@/lib/revenue/w");
    const res = await revenueW(req, [collect[1]!]);
    if (res) return new NextResponse(null, { status: res.status, headers: res.headers });
  }
  const site = await pageDomainRequest(req);
  if (site) return site;
  if (req.nextUrl.pathname.startsWith("/_next/")) return NextResponse.next();
  if (req.nextUrl.pathname.startsWith("/api/")) return decodes(req.nextUrl.pathname) ? NextResponse.next() : doesNotWork();
  const at = publicPathOf(req.nextUrl.pathname);
  const first = at?.entry.rewrite ? await at.entry.rewrite(at.params, req, NextResponse) : null;
  if (first) return first;
  const headers = new Headers(req.headers);
  headers.set(REQUEST_PATH_HEADER, requestPathOf(req.nextUrl));
  const res = NextResponse.next({ request: { headers } });
  if (at?.entry.own) for (const [name, value] of Object.entries(await at.entry.own(at.params, req))) res.headers.set(name, value);
  return res;
}

const COLLECT = /^\/w\/(sit_[A-Za-z0-9]{16})$/;

/** Whether an address's escapes all read. */
function decodes(pathname: string): boolean {
  try {
    decodeURIComponent(pathname);
    return true;
  } catch {
    return false;
  }
}

/** Plain words, never cached or listed. */
const doesNotWork = () =>
  new NextResponse("This link does not work. Open it from the email again.", {
    status: 400,
    headers: { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "content-type": "text/plain; charset=utf-8" },
  });

/**
 * Every path but one upload: a PDF sent to `/api/social/documents`, up to 100 MB, which the framework
 * would cut at 10 MB to hand the proxy a copy. The route checks the origin and the session itself.
 */
export const config = { matcher: ["/((?!api/social/documents$).*)"] };
