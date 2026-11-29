import { NextResponse, type NextRequest } from "next/server";
import { REQUEST_PATH_HEADER, requestPathOf } from "@codefox/shared/auth/return-path.ts";
import { embedAllowedOrigins } from "@/lib/embed/allowlist";
import { framingHeaders, isSigningPath } from "@/lib/embed/origins";

/**
 * Tell the page guard which path this request was for. A server component
 * cannot read its own URL, and `requirePageUser` needs it to send a signed-out
 * visitor to `/login?next=<path>` — the deep link from Fennec's "open in
 * Corsac" otherwise lands on the dashboard. `set`, never `append`: a value the
 * browser sent under the same name is overwritten, and the guard re-validates
 * whatever arrives anyway.
 *
 * Also the one place a page's security headers are decided (the shared baseline, so
 * HSTS, nosniff, referrer and permissions too): every page denies framing, except
 * `/sign/*`, which answers `frame-ancestors` for the embedding allowlist
 * (lib/embed). The allowlist is only read for `/sign`, so no other page pays
 * for it.
 */
export async function proxy(req: NextRequest): Promise<NextResponse> {
  const headers = new Headers(req.headers);
  headers.set(REQUEST_PATH_HEADER, requestPathOf(req.nextUrl));
  const res = NextResponse.next({ request: { headers } });
  const path = req.nextUrl.pathname;
  const allowlist = isSigningPath(path) ? await embedAllowedOrigins() : [];
  for (const [name, value] of Object.entries(framingHeaders(path, allowlist))) res.headers.set(name, value);
  return res;
}

// Pages only: route handlers answer for themselves and never redirect to /login.
// Their framing is denied by next.config.ts.
export const config = { matcher: ["/((?!api/|_next/static|_next/image|favicon.ico).*)"] };
