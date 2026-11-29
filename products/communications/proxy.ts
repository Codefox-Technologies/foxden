import { NextResponse, type NextRequest } from "next/server";
import { loginPathWithReturn, requestPathOf } from "@codefox/shared/auth/return-path.ts";
import { frameAncestorsForPath } from "@/lib/embed/csp";
import { STAFF_COOKIE } from "@/lib/http/auth";

/** The staff pages: a signed-out request for one is sent to sign-in on the server, keeping where it was headed. */
export const STAFF_PAGES = ["/inbox", "/overview", "/settings", "/people", "/channels", "/knowledge"] as const;

function isStaffPage(pathname: string): boolean {
  return STAFF_PAGES.some((page) => pathname === page || pathname.startsWith(`${page}/`));
}

export async function proxy(request: NextRequest) {
  // A staff page asked for with no session cookie at all goes to /login on the server, with the path it asked for
  // as `next`, instead of drawing an empty workspace that leaves only once its first API call answers 401. Only
  // the cookie's presence is read here: whether it is still live is the API's to say, and the page's client gate
  // sends a stale one to the same address.
  if (isStaffPage(request.nextUrl.pathname) && !request.cookies.get(STAFF_COOKIE)?.value) {
    // An absolute Location on the public address (BASE_URL): Next refuses a relative one from the proxy (every
    // signed-out staff page answered 500, "Invalid URL"), and behind the reverse proxy the request's own URL
    // carries Next's listen address.
    const to = new URL(loginPathWithReturn(requestPathOf(request.nextUrl)), process.env.BASE_URL || request.nextUrl.origin);
    return new NextResponse(null, { status: 307, headers: { location: to.href, "cache-control": "no-store" } });
  }
  // The browser enforces the origin list: the two embedded routes may be framed only by listed origins (and the
  // instance itself, for the preview); the hosted chat and the preview page may not be framed at all.
  const policy = await frameAncestorsForPath(request.nextUrl.pathname);
  const response = NextResponse.next();
  if (policy) response.headers.set("content-security-policy", policy);
  return response;
}

export const config = {
  matcher: [
    "/embed/:path*",
    "/chat/:path*",
    "/inbox/:path*",
    "/overview/:path*",
    "/settings/:path*",
    "/people/:path*",
    "/channels/:path*",
    "/knowledge/:path*",
  ],
};
