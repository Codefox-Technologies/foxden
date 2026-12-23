import { NextRequest, NextResponse } from "next/server";
import { codefoxCookieOptions } from "@/lib/codefox-sso";
import { appBaseOr, appUrl } from "@/lib/deployment";
import { beginMicrosoftSignIn, MICROSOFT_OAUTH_COOKIE, MICROSOFT_RETURN_COOKIE, microsoftSignIn } from "@/lib/microsoft-sso";
import { signInReturnPath } from "@/lib/signin-return";

export const runtime = "nodejs";

/**
 * State, nonce and PKCE verifier are single-use, in one httpOnly cookie read back at the callback.
 * `callbackUrl` goes through `signInReturnPath`, which only yields a same-origin path.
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
