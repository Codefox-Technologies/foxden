import { cookies } from "next/headers";
import { newAuthorizationRequest } from "@codefox/shared/auth/oidc.ts";
import { oauthCookieOptions, packOauthState } from "@codefox/shared/auth/oauth-state-cookie.ts";
import { clearedReturnCookieOptions, returnCookieOptions, safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { GOOGLE_OAUTH_COOKIE, SSO_RETURN_COOKIE, signInDoors } from "@/lib/auth/codefox";
import { env, googleOidcConfig } from "@/lib/config/env";


/**
 * Starts the direct Google door. Refused while it is dark (unconfigured, or paired with Admin, which
 * offers Google itself). `?next=` is kept (same-origin paths only) in a cookie of its own, so an OAuth
 * consent page or a deep link resumes after sign-in.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const config = googleOidcConfig();
  if (!config || !signInDoors().google) return Response.redirect(new URL("/login?error=not_configured", env().BASE_URL), 303);
  // Always the account chooser: someone signed in to several Google accounts picks which one.
  const auth = newAuthorizationRequest(config, { prompt: "select_account" });
  const store = await cookies();
  const secure = env().BASE_URL.startsWith("https");
  store.set(GOOGLE_OAUTH_COOKIE, packOauthState({ state: auth.state, nonce: auth.nonce }), oauthCookieOptions(secure));
  const next = safeReturnPath(new URL(request.url).searchParams.get("next"));
  if (next) store.set(SSO_RETURN_COOKIE, next, returnCookieOptions(secure));
  else store.set(SSO_RETURN_COOKIE, "", clearedReturnCookieOptions(secure));
  return Response.redirect(auth.url, 303);
}
