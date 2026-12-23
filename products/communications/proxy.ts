import { NextResponse, type NextRequest } from "next/server";
import { loginPathWithReturn, requestPathOf } from "@codefox/shared/auth/return-path.ts";
import { frameAncestorsForPath } from "@/lib/embed/csp";
import { STAFF_COOKIE } from "@/lib/http/auth";
import { serverSetupUrl } from "@/lib/org";

/** The staff pages: a signed-out request for one is sent to sign-in on the server, keeping where it was headed. */
export const STAFF_PAGES = ["/inbox", "/overview", "/settings", "/channels", "/knowledge"] as const;

function isStaffPage(pathname: string): boolean {
  return STAFF_PAGES.some((page) => pathname === page || pathname.startsWith(`${page}/`));
}

export async function proxy(request: NextRequest) {
  if (isStaffPage(request.nextUrl.pathname) && !request.cookies.get(STAFF_COOKIE)?.value) {
    // An absolute Location on the public address (BASE_URL): Next refuses a relative one from the proxy (every
    // signed-out staff page answered 500, "Invalid URL"), and behind the reverse proxy the request's own URL
    // carries Next's listen address.
    const to = new URL(loginPathWithReturn(requestPathOf(request.nextUrl)), process.env.BASE_URL || request.nextUrl.origin);
    return new NextResponse(null, { status: 307, headers: { location: to.href, "cache-control": "no-store" } });
  }
  // While Foxden Admin is connected it updates and restarts every product, so Updates is Admin's page. Answered here,
  // on the server: a redirect from inside the page draws Settings first.
  const admin = request.nextUrl.pathname === "/settings/updates" ? serverSetupUrl() : null;
  if (admin) return new NextResponse(null, { status: 307, headers: { location: admin, "cache-control": "no-store" } });
  // The browser enforces the origin list: the two embedded routes may be framed only by listed origins (and the
  // instance itself); the hosted chat may not be framed at all.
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
    "/channels/:path*",
    "/knowledge/:path*",
  ],
};
