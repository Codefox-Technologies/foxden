import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { createAssertionClient } from "@codefox/shared/assertions/client.ts";
import type { AssertionClient } from "@codefox/shared/assertions/types.ts";
import { verifyCodefoxCallback } from "@codefox/shared/auth/codefox-callback.ts";
import { foxdenPortalConfig } from "@/config/env";
import { appUrl } from "@/lib/app-url";
import { OAUTH_COOKIE, unpackOauthState } from "@/lib/oauth-cookie";
import { finishSsoSignIn } from "@/lib/sso-callback";

/**
 * Where the Foxden portal sends the browser back. The one-time cookie is cleared whatever happens.
 * `verifyCodefoxCallback` checks `state` before the code, redeems it with the PKCE verifier, verifies the
 * assertion (Ed25519 only, the issuer's JWKS, `iss`, `aud`, 120 s at most) and refuses a `jti` already seen.
 * `finishSsoSignIn` then admits by exactly the rules Google's and Microsoft's are. The subject is under its
 * own provider name, so it can never be mistaken for a Google or Microsoft account.
 */
export const dynamic = "force-dynamic";

// One client per issuer, so its JWKS cache and unknown-`kid` cooldown last across sign-ins.
let portal: { issuer: string; client: AssertionClient } | null = null;
function portalClient(config: { issuer: string; clientId: "management" }): AssertionClient {
  if (portal?.issuer !== config.issuer) {
    portal = { issuer: config.issuer, client: createAssertionClient({ issuer: config.issuer, appId: config.clientId }) };
  }
  return portal.client;
}

export async function GET(request: Request) {
  const store = await cookies();
  const stored = unpackOauthState(store.get(OAUTH_COOKIE)?.value);
  store.delete(OAUTH_COOKIE);

  const config = foxdenPortalConfig();
  if (!config) return NextResponse.redirect(appUrl("/signin?error=not_configured"));

  // A cookie from a Google start carries no verifier, so it cannot complete this callback.
  const verified = await verifyCodefoxCallback({
    params: new URL(request.url).searchParams,
    stored: stored?.verifier ? { state: stored.state, verifier: stored.verifier } : null,
    client: portalClient(config),
    loginPath: "/signin",
  });
  if (!verified.ok) return NextResponse.redirect(appUrl(verified.redirect));

  const { claims } = verified;
  return finishSsoSignIn(
    request,
    { provider: "foxden", subject: claims.sub, email: claims.email, name: claims.name, picture: null },
    stored!.next,
    stored!.invite,
  );
}
