import { buildAuthorizeUrl, codefoxCookieOptions, newPkce, packCodefoxState } from "@codefox/shared/auth/codefox-client.ts";
import { clearedReturnCookieOptions, returnCookieOptions, safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { serializeCookie } from "@codefox/shared/auth/session-cookie.ts";
import { CODEFOX_OAUTH_COOKIE, CODEFOX_RETURN_COOKIE } from "@/lib/auth/codefox";
import { codefoxAuthConfig } from "@/lib/config";
import { secureCookies } from "@/lib/http/auth";

/**
 * A GET because it is reached from a link; the CSRF protection is the `state` compared on return.
 * Anything but a same-origin relative `?next=` clears the cookie, or an abandoned attempt's destination would surface
 * in a later sign-in.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const auth = codefoxAuthConfig();
  // Off unless CODEFOX_AUTH_ISSUER is set: the button is not drawn and the route does not exist.
  if (!auth) return new Response(null, { status: 404 });

  const { state, verifier, challenge } = newPkce();
  const secure = secureCookies();
  const next = safeReturnPath(new URL(request.url).searchParams.get("next"));
  const headers = new Headers({ location: buildAuthorizeUrl(auth, { state, challenge }) });
  headers.append("set-cookie", serializeCookie(CODEFOX_OAUTH_COOKIE, packCodefoxState({ state, verifier }), codefoxCookieOptions(secure)));
  headers.append("set-cookie", next
    ? serializeCookie(CODEFOX_RETURN_COOKIE, next, returnCookieOptions(secure))
    : serializeCookie(CODEFOX_RETURN_COOKIE, "", clearedReturnCookieOptions(secure)));
  return new Response(null, { status: 303, headers });
}
