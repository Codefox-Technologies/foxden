import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { newAuthorizationRequest } from "@codefox/shared/auth/oidc.ts";
import { googleOidcConfig } from "@/config/env";
import { db } from "@/db/client";
import { providerOpen } from "@/modules/signin/doors";
import { appUrl } from "@/lib/app-url";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { inviteToken, OAUTH_COOKIE, oauthCookieOptions, packOauthState } from "@/lib/oauth-cookie";

/**
 * Start the console's Google sign-in.
 *
 * A GET rather than a form POST because it is reached from a link on the
 * sign-in page and from `?next=` redirects, and it is safe: it mutates nothing
 * server-side. The CSRF protection this flow needs is the `state` value, which
 * lives in the cookie set below — not a token on the request that starts it.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const config = googleOidcConfig();
  if (!config) {
    // Fail closed and legibly. Redirecting to Google with `client_id=undefined`
    // produces a Google error page that says nothing about which of our
    // variables is missing.
    return NextResponse.redirect(appUrl("/signin?error=not_configured"));
  }
  // Switched off by the Owner (Sign-in → Ways to sign in): a hand-made link gets no further than the hidden button.
  if (!(await providerOpen(db, "google"))) return NextResponse.redirect(appUrl("/signin?error=not_configured"));

  const url = new URL(request.url);
  const requested = url.searchParams.get("next");

  // `reauth=1`: a product asked for a fresh sign-in (amendment S4). Google is asked to check the person again
  // (`max_age=0`), and the account picker makes it a deliberate step even where Google's own session answers.
  const reauth = url.searchParams.get("reauth") === "1";
  const auth = newAuthorizationRequest(config, {
    // `select_account` only when the user explicitly asked to switch, so a
    // returning admin is not made to pick their account every twelve hours.
    prompt: reauth || url.searchParams.get("switch") === "1" ? "select_account" : undefined,
    ...(reauth ? { maxAge: 0 } : {}),
  });

  const store = await cookies();
  store.set(
    OAUTH_COOKIE,
    // `invite`: started from an invitation's page, whose address the callback holds the account to.
    packOauthState({ state: auth.state, nonce: auth.nonce, next: safeReturnPath(requested), invite: inviteToken(url.searchParams.get("invite")) }),
    oauthCookieOptions(),
  );

  return NextResponse.redirect(auth.url);
}
