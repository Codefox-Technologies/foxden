import { relayForward } from "@codefox/shared/integrations/relay.ts";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { exchangeGoogleCode, statesMatch } from "@codefox/shared/auth/oidc.ts";
import { googleOidcConfig } from "@/config/env";
import { db } from "@/db/client";
import { providerOpen } from "@/modules/signin/doors";
import { appUrl } from "@/lib/app-url";
import { OAUTH_COOKIE, unpackOauthState } from "@/lib/oauth-cookie";
import { finishPhotoImport } from "@/lib/photo-import";
import { finishSsoSignIn } from "@/lib/sso-callback";

/**
 * Where Google sends the browser back.
 *
 * The order of operations is the security of the whole flow, so it is written
 * out rather than left to the reader:
 *
 *   1. **Clear the one-time cookie first, on every path.** A `state` that
 *      survives its callback can be replayed into a second one.
 *   2. **Check `state` before touching the code.** The code is attacker-
 *      supplied; the state proves this callback belongs to a flow *this*
 *      browser started, which is what stops a login-CSRF that signs the victim
 *      into the attacker's account.
 *   3. **Exchange, then check the claims** (`aud`, `nonce`, `exp`,
 *      `email_verified`) — all inside `exchangeGoogleCode`.
 *   4. **Then, and only then, ask who this is** and mint a session —
 *      `finishSsoSignIn`, shared with the Microsoft callback.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  // A product's flow relayed through this callback (`integrations/relay.ts`): hand it on, touch nothing of Admin's.
  const relayed = relayForward(process.env, request.url);
  if (relayed) return NextResponse.redirect(relayed, 302);
  const url = new URL(request.url);
  const store = await cookies();

  // Step 1. Read it, then delete it, before any branch below can return early.
  const stored = unpackOauthState(store.get(OAUTH_COOKIE)?.value);
  store.delete(OAUTH_COOKIE);

  const back = (path: string) => NextResponse.redirect(appUrl(path));

  const config = googleOidcConfig();
  if (!config) return back("/signin?error=not_configured");
  // Switched off by the Owner (Sign-in → Ways to sign in): a hand-made link gets no further than the hidden button.
  if (!(await providerOpen(db, "google"))) return back("/signin?error=not_configured");

  // Google reports a user who declined consent here. Not a failure worth an
  // error page — they pressed cancel.
  if (url.searchParams.get("error")) return back(stored?.purpose === "photo" ? "/profile?photo=cancelled" : "/signin?error=cancelled");

  // Step 2. A callback with nothing to compare against cannot be verified, and
  // an unverifiable callback is refused — never treated as "no state required".
  if (!stored || !statesMatch(stored.state, url.searchParams.get("state"))) {
    return back("/signin?error=state_mismatch");
  }

  const code = url.searchParams.get("code");
  if (!code) return back("/signin?error=no_code");

  // Step 3.
  const exchange = await exchangeGoogleCode(config, code, { nonce: stored.nonce });
  if (!exchange.ok) {
    // The detail goes to the server log, never to the browser: it can carry
    // Google's own error text, and an error page that reflects it is a place to
    // put content of an attacker's choosing.
    console.warn(`[signin] google exchange failed: ${exchange.failure} — ${exchange.detail}`);
    return back(`/signin?error=${exchange.failure}`);
  }

  // Step 4. The profile page's photo import shares this address and everything above, and stops here: it signs
  // nobody in (`lib/photo-import.ts`).
  if (stored.purpose === "photo") return finishPhotoImport(stored, { google: exchange.identity.picture });
  return finishSsoSignIn(request, exchange.identity, stored.next, stored.invite);
}
