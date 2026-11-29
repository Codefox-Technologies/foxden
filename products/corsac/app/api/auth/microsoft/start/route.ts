import { cookies } from "next/headers";
import { entraAuthorizeRequest, packEntraState } from "@codefox/shared/auth/entra.ts";
import { signInDoors } from "@/lib/auth/codefox";
import { ENTRA_OAUTH_COOKIE, oauthCookieOptions } from "@/lib/auth/oauth-cookie";
import { entraConfig, env } from "@/lib/config/env";
import { urlOn } from "@codefox/shared/http/base-path.ts";

/** The direct Microsoft door, the twin of the Google start route. A GET
 *  because it is reached from a link and mutates nothing server-side; the
 *  state, nonce and PKCE verifier travel in one httpOnly cookie, never the URL. */
export const dynamic = "force-dynamic";

export async function GET() {
  const config = entraConfig();
  // Refused while it is dark (unconfigured, or Codefox configured), as the Google door is.
  if (!config || !signInDoors().entra) return Response.redirect(urlOn(env().BASE_URL, "/login?error=not_configured"), 303);

  // The account picker, as Google's start asks for its chooser.
  const request = entraAuthorizeRequest(config, { prompt: "select_account" });
  (await cookies()).set(
    ENTRA_OAUTH_COOKIE,
    packEntraState({ state: request.state, verifier: request.verifier, nonce: request.nonce }),
    oauthCookieOptions(),
  );
  return Response.redirect(request.url, 303);
}
