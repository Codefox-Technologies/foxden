import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { entraAuthorizeRequest } from "@codefox/shared/auth/entra.ts";
import { entraConfig } from "@/config/env";
import { db } from "@/db/client";
import { providerOpen } from "@/modules/signin/doors";
import { appUrl } from "@/lib/app-url";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { inviteToken, OAUTH_COOKIE, oauthCookieOptions, packOauthState } from "@/lib/oauth-cookie";

/**
 * Start the console's Microsoft (Entra ID) sign-in — the Google start route's
 * twin: a safe GET, with the CSRF protection in the `state` it parks in the
 * cookie below, beside the nonce and the PKCE verifier.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const config = entraConfig();
  if (!config) return NextResponse.redirect(appUrl("/signin?error=not_configured"));
  // Switched off by the Owner (Sign-in → Ways to sign in): a hand-made link gets no further than the hidden button.
  if (!(await providerOpen(db, "entra"))) return NextResponse.redirect(appUrl("/signin?error=not_configured"));

  const url = new URL(request.url);
  // The account picker only when asked, as the Google start route does. `reauth=1` (a product asked for a fresh
  // sign-in, amendment S4) makes Microsoft ask for the credential again.
  const auth = entraAuthorizeRequest(config, {
    prompt: url.searchParams.get("reauth") === "1"
      ? "login"
      : url.searchParams.get("switch") === "1" ? "select_account" : undefined,
  });
  const store = await cookies();
  store.set(
    OAUTH_COOKIE,
    packOauthState({
      state: auth.state,
      nonce: auth.nonce,
      verifier: auth.verifier,
      next: safeReturnPath(url.searchParams.get("next")),
      // Started from an invitation's page: the callback holds the account to its address.
      invite: inviteToken(url.searchParams.get("invite")),
    }),
    oauthCookieOptions(),
  );

  return NextResponse.redirect(auth.url);
}
