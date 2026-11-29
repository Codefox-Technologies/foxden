import { completeCodefoxSignIn } from "@codefox/shared/auth/codefox-callback.ts";
import { clearedCodefoxCookieOptions, unpackCodefoxState } from "@codefox/shared/auth/codefox-client.ts";
import { clearedReturnCookieOptions, safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { serializeCookie } from "@codefox/shared/auth/session-cookie.ts";
import { readCookie } from "@codefox/shared/http/cookies.ts";
import { refreshAccessNow } from "@/lib/access/feed";
import { CODEFOX_OAUTH_COOKIE, CODEFOX_RETURN_COOKIE, codefoxAuthClient } from "@/lib/auth/codefox";
import { createSession, provisionCodefoxUser } from "@/lib/auth/service";
import { config } from "@/lib/config";
import { getDatabase } from "@/lib/db/client";
import { secureCookies, staffSessionCookie } from "@/lib/http/auth";

/**
 * Where Codefox Admin sends the browser back. Verifying, provisioning and the link report are the suite's
 * (`completeCodefoxSignIn`); the session minted afterwards is this product's own, so Admin is never on the
 * per-request path.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const client = codefoxAuthClient();
  if (!client) return new Response(null, { status: 404 });

  const secure = secureCookies();
  const stored = unpackCodefoxState(readCookie(request, CODEFOX_OAUTH_COOKIE) ?? undefined);
  // Re-validated: it came back from a cookie the browser held.
  const requested = safeReturnPath(readCookie(request, CODEFOX_RETURN_COOKIE));
  // Both are cleared on every path — a readable state can be replayed.
  const headers = new Headers();
  headers.append("set-cookie", serializeCookie(CODEFOX_OAUTH_COOKIE, "", clearedCodefoxCookieOptions(secure)));
  headers.append("set-cookie", serializeCookie(CODEFOX_RETURN_COOKIE, "", clearedReturnCookieOptions(secure)));
  const back = (path: string) => {
    headers.set("location", new URL(path, config().BASE_URL).toString());
    return new Response(null, { status: 303, headers });
  };

  const result = await completeCodefoxSignIn({
    params: new URL(request.url).searchParams,
    stored,
    client,
    provision: (claims) => provisionCodefoxUser(getDatabase(), claims),
    // Fold the feed once the link report has told Admin which Culpeo id this identity is.
    // Without it the operator who just signed in reads as `no_grant` until the next refresh,
    // because the grant was written before this account existed to carry it.
    refreshAccess: refreshAccessNow,
  });
  if (!result.ok) return back(result.redirect);

  const session = await createSession(getDatabase(), result.user.id, new Date(), result.claims.sid ?? null);
  headers.append("set-cookie", staffSessionCookie(session.token, session.expiresAt));
  return back(requested ?? "/inbox");
}
