import "server-only";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { entraAuthorizeRequest, evaluateEntraIdentity, exchangeEntraCode } from "@codefox/shared/auth/entra.ts";
import { exchangeGoogleCode, newAuthorizationRequest, statesMatch } from "@codefox/shared/auth/oidc.ts";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { relayForward } from "@codefox/shared/integrations/relay.ts";
import { entraConfig, googleOidcConfig } from "@/config/env";
import { db } from "@/db/client";
import { appUrl } from "@/lib/app-url";
import {
  accountCookieOptions, GOOGLE_ACCOUNT_COOKIE, inviteToken, OAUTH_COOKIE, oauthCookieOptions, packOauthState, rememberedAccount, signedIn, unpackOauthState,
} from "@/lib/oauth-cookie";
import { finishPhotoImport, PHOTO_SCOPES } from "@/lib/photo-import";
import { finishSsoSignIn } from "@/lib/sso-callback";
import { providerOpen } from "@/modules/signin/doors";

/** The console's Google and Microsoft (Entra ID) sign-in: off to the provider, and back through one set of checks. */

export type ProviderDoor = "google" | "entra";

const back = (path: string) => NextResponse.redirect(appUrl(path));

/** One provider's settings, or null while it is not set up or the Owner switched it off (Sign-in, Ways to sign in). */
async function openDoor(provider: ProviderDoor) {
  // Fail closed and legibly. Redirecting to Google with `client_id=undefined` produces a Google error page that says
  // nothing about which of our variables is missing.
  const google = provider === "google" ? googleOidcConfig() : null;
  const entra = provider === "entra" ? entraConfig() : null;
  // A hand-made link gets no further than the hidden button.
  if ((!google && !entra) || !(await providerOpen(db, provider))) return null;
  return google ? { provider: "google" as const, config: google } : { provider: "entra" as const, config: entra! };
}

/**
 * Start a sign-in.
 *
 * A GET rather than a form POST because it is reached from a link on the sign-in page and from `?next=` redirects,
 * and it is safe: it mutates nothing server-side. The CSRF protection this flow needs is the `state` value, which
 * lives in the cookie set below, not a token on the request that starts it.
 */
export async function startSignIn(request: Request, provider: ProviderDoor): Promise<NextResponse> {
  const door = await openDoor(provider);
  if (!door) return back("/signin?error=not_configured");

  const { searchParams } = new URL(request.url);
  // `reauth=1`: a product asked for a fresh sign-in (amendment S4), so the provider is asked to check the person again.
  const reauth = searchParams.get("reauth") === "1";
  const switching = searchParams.get("switch") === "1";
  const store = await cookies();

  let auth: { url: string; state: string; nonce: string; verifier?: string };
  if (door.provider === "google") {
    // The account this browser signed in with last time is asked for by name, so a returning person is not made to
    // pick it. With none, or when they asked to switch, Google shows its picker: left to itself it takes whichever
    // account the browser has open first, and refuses one outside the workspace before it ever comes back here.
    const known = switching ? undefined : rememberedAccount(store.get(GOOGLE_ACCOUNT_COOKIE)?.value);
    auth = newAuthorizationRequest(door.config, {
      // The picker makes a fresh sign-in a deliberate step even where Google's own session answers.
      prompt: reauth || !known ? "select_account" : undefined,
      ...(known ? { loginHint: known } : {}),
      ...(reauth ? { maxAge: 0 } : {}),
    });
  } else {
    // Microsoft's account picker only when asked.
    auth = entraAuthorizeRequest(door.config, { prompt: reauth ? "login" : switching ? "select_account" : undefined });
  }

  store.set(
    OAUTH_COOKIE,
    packOauthState({
      state: auth.state,
      nonce: auth.nonce,
      verifier: auth.verifier,
      next: safeReturnPath(searchParams.get("next")),
      // Started from an invitation's page: the callback holds the account to its address.
      invite: inviteToken(searchParams.get("invite")),
    }),
    oauthCookieOptions(),
  );
  return NextResponse.redirect(auth.url);
}

/**
 * Where Google or Microsoft sends the browser back.
 *
 * The order of operations is the security of the whole flow, so it is written out rather than left to the reader:
 *
 *   1. **Clear the one-time cookie first, on every path.** A `state` that survives its callback can be replayed into
 *      a second one.
 *   2. **Check `state` before touching the code.** The code is attacker-supplied; the state proves this callback
 *      belongs to a flow *this* browser started, which is what stops a login-CSRF that signs the victim into the
 *      attacker's account.
 *   3. **Exchange, then check the claims.** Google's (`aud`, `nonce`, `exp`, `email_verified`) are all inside
 *      `exchangeGoogleCode`. Microsoft has one more gate, `evaluateEntraIdentity`: the tenant allowlist, the
 *      tenant-scoped issuer, no guests, and `xms_edov`, without which a tenant admin could point a member's mail at
 *      somebody else's address. The subject handed on is the Entra `oid`, stable across apps and renames.
 *   4. **Then, and only then, ask who this is** and mint a session (`finishSsoSignIn`).
 *
 * The profile page's photo import shares this address and steps 1 to 3, and stops there: it signs nobody in
 * (`lib/photo-import.ts`), so whose tenant the picture came from does not matter.
 */
export async function finishSignIn(request: Request, provider: ProviderDoor): Promise<NextResponse> {
  // A product's flow relayed through this callback (`integrations/relay.ts`): hand it on, touch nothing of Admin's.
  const relayed = relayForward(process.env, request.url);
  if (relayed) return NextResponse.redirect(relayed, 302);
  const { searchParams } = new URL(request.url);
  const store = await cookies();

  // Step 1. Read it, then delete it, before any branch below can return early.
  const stored = unpackOauthState(store.get(OAUTH_COOKIE)?.value);
  store.delete(OAUTH_COOKIE);

  const door = await openDoor(provider);
  if (!door) return back("/signin?error=not_configured");

  // The provider reports a user who declined consent here. Not a failure worth an error page: they pressed cancel.
  if (searchParams.get("error")) return back(stored?.purpose === "photo" ? "/profile?photo=cancelled" : "/signin?error=cancelled");

  // Step 2. A callback with nothing to compare against cannot be verified, and an unverifiable callback is refused,
  // never treated as "no state required". A cookie from a Google start carries no verifier, so it cannot complete a
  // Microsoft callback either.
  if (!stored || (door.provider === "entra" && !stored.verifier) || !statesMatch(stored.state, searchParams.get("state"))) {
    return back("/signin?error=state_mismatch");
  }
  const code = searchParams.get("code");
  if (!code) return back("/signin?error=no_code");

  // Step 3. A failure's detail goes to the server log, never to the browser: it can carry the provider's own error
  // text, and an error page that reflects it is a place to put content of an attacker's choosing.
  if (door.provider === "google") {
    const exchange = await exchangeGoogleCode(door.config, code, { nonce: stored.nonce });
    if (!exchange.ok) return exchangeFailed(provider, exchange);
    if (stored.purpose === "photo") return finishPhotoImport(stored, { google: exchange.identity.picture });

    // Step 4.
    const done = await finishSsoSignIn(request, exchange.identity, stored.next, stored.invite);
    // Remember the account only when it got in, so the next sign-in asks Google for it by name.
    const account = rememberedAccount(exchange.identity.email);
    if (account && signedIn(done.headers.get("location"))) done.cookies.set(GOOGLE_ACCOUNT_COOKIE, account, accountCookieOptions());
    return done;
  }

  const exchange = await exchangeEntraCode(door.config, code, {
    verifier: stored.verifier!,
    nonce: stored.nonce,
    // The photo import asked Microsoft for `User.Read` as well; the token then carries it.
    ...(stored.purpose === "photo" ? { extraScopes: PHOTO_SCOPES } : {}),
  });
  if (!exchange.ok) return exchangeFailed(provider, exchange);
  if (stored.purpose === "photo") return finishPhotoImport(stored, { microsoftToken: exchange.accessToken });

  const decision = evaluateEntraIdentity(exchange.claims, door.config.allowedTenants);
  if (!decision.ok || !decision.subject) {
    // One code for every refusal, as `EntraRejection` intends: the page must not tell a stranger which tenants exist.
    // The reason goes to the log.
    console.warn(`[signin] entra refused: ${decision.ok ? "token carried no oid or sub" : `${decision.reason}: ${decision.detail}`}`);
    return back("/signin?error=microsoft_refused");
  }

  // Step 4.
  const identity = { provider: "entra" as const, subject: decision.subject, email: decision.email, name: decision.name, picture: null };
  return finishSsoSignIn(request, identity, stored.next, stored.invite);
}

function exchangeFailed(provider: ProviderDoor, exchange: { failure: string; detail: string }): NextResponse {
  console.warn(`[signin] ${provider} exchange failed: ${exchange.failure}: ${exchange.detail}`);
  return back(`/signin?error=${exchange.failure}`);
}
