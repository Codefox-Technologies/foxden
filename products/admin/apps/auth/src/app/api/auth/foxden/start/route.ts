import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { buildAuthorizeUrl, newPkce } from "@codefox/shared/auth/codefox-client.ts";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { foxdenPortalConfig } from "@/config/env";
import { appUrl } from "@/lib/app-url";
import { inviteToken, OAUTH_COOKIE, oauthCookieOptions, packOauthState } from "@/lib/oauth-cookie";

/**
 * "Continue with Foxden". `state` and the PKCE verifier stay in the one-time cookie the Google and Microsoft
 * starts use. A safe GET, as theirs are; the portal's installation page links straight here.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const config = foxdenPortalConfig();
  if (!config) return NextResponse.redirect(appUrl("/signin?error=not_configured"));

  const url = new URL(request.url);
  const pkce = newPkce();
  const store = await cookies();
  store.set(
    OAUTH_COOKIE,
    packOauthState({
      state: pkce.state,
      // The cookie's shape asks for one; the portal binds its code to the PKCE verifier, and the callback refuses a
      // repeated `jti`.
      nonce: randomBytes(16).toString("base64url"),
      verifier: pkce.verifier,
      next: safeReturnPath(url.searchParams.get("next")),
      invite: inviteToken(url.searchParams.get("invite")),
    }),
    oauthCookieOptions(),
  );
  return NextResponse.redirect(buildAuthorizeUrl(config, { state: pkce.state, challenge: pkce.challenge }));
}
