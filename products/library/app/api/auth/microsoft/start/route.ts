import { cookies } from "next/headers";
import { entraAuthorizeRequest, packEntraState } from "@codefox/shared/auth/entra.ts";
import { oauthCookieOptions } from "@codefox/shared/auth/oauth-state-cookie.ts";
import { clearedReturnCookieOptions, returnCookieOptions, safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { ENTRA_OAUTH_COOKIE, SSO_RETURN_COOKIE, signInDoors } from "@/lib/auth/codefox";
import { entraConfig, env } from "@/lib/config/env";


/**
 * Starts the direct Microsoft door. Refused while it is dark (unconfigured, or paired with Admin).
 * The state, nonce and PKCE verifier travel in one httpOnly cookie, never in the URL; `?next=` is kept
 * (same-origin paths only) in a cookie of its own, as the Google and Codefox doors keep it.
 */
export const dynamic = "force-dynamic";

export async function GET(incoming: Request) {
  const config = entraConfig();
  if (!config || !signInDoors().entra) return Response.redirect(new URL("/login?error=not_configured", env().BASE_URL), 303);
  const request = entraAuthorizeRequest(config);
  const store = await cookies();
  const secure = env().BASE_URL.startsWith("https");
  store.set(ENTRA_OAUTH_COOKIE, packEntraState({ state: request.state, verifier: request.verifier, nonce: request.nonce }), oauthCookieOptions(secure));
  const next = safeReturnPath(new URL(incoming.url).searchParams.get("next"));
  if (next) store.set(SSO_RETURN_COOKIE, next, returnCookieOptions(secure));
  else store.set(SSO_RETURN_COOKIE, "", clearedReturnCookieOptions(secure));
  return Response.redirect(request.url, 303);
}
