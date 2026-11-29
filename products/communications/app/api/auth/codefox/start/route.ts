import { buildAuthorizeUrl, codefoxCookieOptions, newPkce, packCodefoxState } from "@codefox/shared/auth/codefox-client.ts";
import { clearedReturnCookieOptions, returnCookieOptions, safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { serializeCookie } from "@codefox/shared/auth/session-cookie.ts";
import { CODEFOX_OAUTH_COOKIE, CODEFOX_RETURN_COOKIE } from "@/lib/auth/codefox";
import { codefoxAuthConfig } from "@/lib/config";
import { secureCookies } from "@/lib/http/auth";

/**
 * Start "Sign in with Codefox": send the browser to Codefox Admin's `/api/authorize` with a fresh PKCE challenge,
 * keeping the verifier in an httpOnly cookie this origin reads back at the callback. A GET because it is reached
 * from a link and changes nothing server-side; the CSRF protection is the `state` compared on return.
 *
 * `?next=` is where the person was headed. Only a same-origin relative path is kept, in its own cookie; any other
 * value — and none — clears it, so an abandoned attempt's destination cannot surface in a later sign-in.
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
