import { NextResponse, type NextRequest } from "next/server";
import { REQUEST_PATH_HEADER, requestPathOf } from "@codefox/shared/auth/return-path.ts";
import { embedAllowedOrigins } from "@/lib/embed/allowlist";
import { framingHeaders, isSigningPath } from "@/lib/embed/origins";

/**
 * A server component cannot read its own URL, so this tells `requirePageUser` the path for `/login?next=`.
 * `set`, never `append`, so a value the browser sent is overwritten.
 * Also the one place a page's security headers are decided: every page denies framing except `/sign/*`, which
 * answers for the embedding allowlist (lib/embed).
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

// Pages only: route handlers never redirect to /login, and next.config.ts denies their framing.
export const config = { matcher: ["/((?!api/|_next/static|_next/image|favicon.ico).*)"] };
