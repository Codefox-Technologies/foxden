import { NextRequest, NextResponse } from "next/server";
import {
  beginCodefoxSignIn,
  CODEFOX_OAUTH_COOKIE,
  CODEFOX_RETURN_COOKIE,
  codefoxAuthConfig,
  codefoxCookieOptions,
} from "@/lib/codefox-sso";
import { appBaseOr, appUrl } from "@/lib/deployment";
import { signInReturnPath } from "@/lib/signin-return";

export const runtime = "nodejs";

/**
 * Central sign-in entry point: bounce to Codefox Auth's `/api/authorize` with a
 * fresh PKCE challenge, keeping the verifier in an httpOnly cookie this origin
 * reads back at the callback. The CSRF protection is the `state` in that
 * cookie, compared on return.
 *
 * Sits under `/api/auth/` so the middleware matcher's existing `api/auth`
 * exclusion covers it; a static segment wins over Auth.js's `[...nextauth]`
 * catch-all beside it. `callbackUrl` and a parked MCP authorization request
 * are honoured the way the Google button honours them — through
 * `signInReturnPath`, which only ever yields a same-origin path.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  // Only a navigation starts a sign-in. A fetch that lands here (the page's polling redirected through /signin, or
  // the client router's RSC fetch of a page that redirects here) would mint a fresh state cookie over the one the
  // person's real sign-in is carrying, and that sign-in then fails its state check at the callback. A browser
  // that sends no Fetch Metadata is treated as navigating, as before.
  const mode = req.headers.get("sec-fetch-mode");
  if (mode && mode !== "navigate") {
    return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: { "cache-control": "no-store" } });
  }
  const config = codefoxAuthConfig();
  // Fail closed and legibly rather than building an authorize URL with an
  // undefined issuer. The sign-in page has copy for `Configuration`.
  if (!config) {
    return NextResponse.redirect(appUrl("/signin?error=Configuration", req.url));
  }
  const { authorizeUrl, stateCookie } = beginCodefoxSignIn(config);
  const res = NextResponse.redirect(authorizeUrl);
  res.cookies.set(CODEFOX_OAUTH_COOKIE, stateCookie, codefoxCookieOptions());
  const returnTo = signInReturnPath(req.nextUrl.searchParams, appBaseOr(req.url));
  if (returnTo !== "/") res.cookies.set(CODEFOX_RETURN_COOKIE, returnTo, codefoxCookieOptions());
  return res;
}
