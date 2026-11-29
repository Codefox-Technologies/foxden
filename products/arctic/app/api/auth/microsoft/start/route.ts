import { NextRequest, NextResponse } from "next/server";
import { codefoxCookieOptions } from "@/lib/codefox-sso";
import { appBaseOr, appUrl } from "@/lib/deployment";
import { beginMicrosoftSignIn, MICROSOFT_OAUTH_COOKIE, MICROSOFT_RETURN_COOKIE, microsoftSignIn } from "@/lib/microsoft-sso";
import { signInReturnPath } from "@/lib/signin-return";

export const runtime = "nodejs";

/**
 * The Microsoft door's first leg: off to Microsoft with fresh single-use
 * secrets (state, nonce, PKCE verifier) in one httpOnly cookie this origin
 * reads back at the callback. Refused while the door is dark. `callbackUrl` is
 * honoured as the Google button honours it, through `signInReturnPath`. Under
 * `/api/auth/`, so the middleware matcher's exclusion covers it, beside the
 * Codefox leg.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const setup = microsoftSignIn();
  if (!setup) return NextResponse.redirect(appUrl("/signin?error=Configuration", req.url));
  const { authorizeUrl, stateCookie } = beginMicrosoftSignIn(setup);
  const res = NextResponse.redirect(authorizeUrl);
  res.cookies.set(MICROSOFT_OAUTH_COOKIE, stateCookie, codefoxCookieOptions());
  const returnTo = signInReturnPath(req.nextUrl.searchParams, appBaseOr(req.url));
  if (returnTo !== "/") res.cookies.set(MICROSOFT_RETURN_COOKIE, returnTo, codefoxCookieOptions());
  return res;
}
