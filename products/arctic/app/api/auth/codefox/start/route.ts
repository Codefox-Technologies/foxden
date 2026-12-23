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
 * The CSRF protection is the `state` in the httpOnly cookie, compared on return. `callbackUrl` goes through
 * `signInReturnPath`, which only ever yields a same-origin path.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  // Only a navigation starts a sign-in: a fetch that lands here (a poll or an RSC fetch redirected through
  // /signin) would replace the state cookie of the person's real sign-in, which then fails its state check. A
  // browser that sends no Fetch Metadata is treated as navigating.
  const mode = req.headers.get("sec-fetch-mode");
  if (mode && mode !== "navigate") {
    return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: { "cache-control": "no-store" } });
  }
  const config = codefoxAuthConfig();
  // Fail closed rather than build an authorize URL with an undefined issuer.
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
