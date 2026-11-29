import { relayAuthorizeUrl } from "@codefox/shared/integrations/relay.ts";
import { cookies } from "next/headers";
import { newAuthorizationRequest } from "@codefox/shared/auth/oidc.ts";
import { packOauthState } from "@codefox/shared/auth/oauth-state-cookie.ts";
import { signInDoors } from "@/lib/auth/codefox";
import { OAUTH_COOKIE, oauthCookieOptions } from "@/lib/auth/oauth-cookie";
import { env, googleOidcConfig } from "@/lib/config/env";
import { urlOn } from "@codefox/shared/http/base-path.ts";

/** A GET because it is reached from a link and mutates nothing server-side.
 *  The CSRF protection this flow needs is the `state` in the cookie below. */
export const dynamic = "force-dynamic";

export async function GET() {
  const config = googleOidcConfig();
  // Fail closed and legibly: redirecting to Google with client_id=undefined
  // produces a Google error page that names none of our variables. A door the
  // login page does not draw (Codefox configured) is refused the same way — a
  // hidden button with a live route would still be a second way in.
  if (!config || !signInDoors().google) return Response.redirect(urlOn(env().BASE_URL, "/login?error=not_configured"), 303);

  // Always show the account chooser: a person signed into several Google
  // accounts must be able to pick which one signs in here, rather than Google
  // silently reusing whichever it saw last.
  const auth = newAuthorizationRequest(config, { prompt: "select_account" });
  (await cookies()).set(
    OAUTH_COOKIE,
    packOauthState({ state: auth.state, nonce: auth.nonce }),
    oauthCookieOptions(),
  );
  return Response.redirect(relayAuthorizeUrl(env(), "corsac.google", auth.url), 303);
}
