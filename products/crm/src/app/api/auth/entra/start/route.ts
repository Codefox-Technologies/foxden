import { relayAuthorizeUrl } from "@codefox/shared/integrations/relay.ts";
import { NextRequest, NextResponse } from "next/server";
import { entraConfig, env } from "@/config/env";
import { ENTRA_OAUTH_COOKIE, entraCookieOptions } from "@/modules/auth/entra-cookie";
import { signInDoors } from "@/modules/auth/sign-in-doors";
import { entraAuthorizeRequest, packEntraState } from "@codefox/shared/auth/entra.ts";
import { clearedReturnCookieOptions, returnCookieOptions, safeReturnPath } from "@codefox/shared/auth/return-path.ts";

export const runtime = "nodejs";

/**
 * Refused while the Microsoft door is dark (`signInDoors`). The single-use secrets go in an httpOnly
 * cookie, not in `state`: `state` travels through the browser and Microsoft's logs, and a nonce shown to
 * the party it binds is not a nonce.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const loginUrl = `${env().APP_ORIGIN}/login`;
  const config = entraConfig();
  if (!config || !signInDoors().entra) return NextResponse.redirect(`${loginUrl}?error=sso_unavailable`);

  const request = entraAuthorizeRequest(config);
  const secure = env().NODE_ENV === "production";
  const res = NextResponse.redirect(relayAuthorizeUrl(env(), "fennec.entra", request.url));
  res.cookies.set(
    ENTRA_OAUTH_COOKIE,
    packEntraState({ state: request.state, verifier: request.verifier, nonce: request.nonce }),
    entraCookieOptions(),
  );

  const next = safeReturnPath(req.nextUrl.searchParams.get("next"));
  if (next) res.cookies.set("oauth_return", next, returnCookieOptions(secure));
  else res.cookies.set("oauth_return", "", clearedReturnCookieOptions(secure));
  return res;
}
