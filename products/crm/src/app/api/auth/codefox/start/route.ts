import { NextRequest, NextResponse } from "next/server";
import { codefoxAuthConfig, env } from "@/config/env";
import { buildAuthorizeUrl, newPkce, packCodefoxState } from "@codefox/shared/auth/codefox-client.ts";
import { clearedReturnCookieOptions, returnCookieOptions, safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { CODEFOX_OAUTH_COOKIE, codefoxCookieOptions } from "@/modules/auth/codefox";

export const runtime = "nodejs";

/**
 * The PKCE verifier and the `state` compared on return stay in an httpOnly cookie. Only a same-origin
 * relative `?next=` is kept (`safeReturnPath`); any other value, and none, clears the cookie so an
 * abandoned attempt's destination cannot surface later.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const config = codefoxAuthConfig();
  // Fail closed rather than building an authorize URL with an undefined issuer.
  if (!config) return NextResponse.redirect(`${env().APP_ORIGIN}/login?error=sso_unavailable`);

  const { state, verifier, challenge } = newPkce();
  const res = NextResponse.redirect(buildAuthorizeUrl(config, { state, challenge }));
  res.cookies.set(CODEFOX_OAUTH_COOKIE, packCodefoxState({ state, verifier }), codefoxCookieOptions());
  const next = safeReturnPath(req.nextUrl.searchParams.get("next"));
  const secure = env().NODE_ENV === "production";
  if (next) res.cookies.set("oauth_return", next, returnCookieOptions(secure));
  else res.cookies.set("oauth_return", "", clearedReturnCookieOptions(secure));
  return res;
}
