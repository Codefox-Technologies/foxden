import { relayForward } from "@codefox/shared/integrations/relay.ts";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { evaluateEntraIdentity, exchangeEntraCode } from "@codefox/shared/auth/entra.ts";
import { statesMatch } from "@codefox/shared/auth/oidc.ts";
import { entraConfig } from "@/config/env";
import { db } from "@/db/client";
import { providerOpen } from "@/modules/signin/doors";
import { appUrl } from "@/lib/app-url";
import { OAUTH_COOKIE, unpackOauthState } from "@/lib/oauth-cookie";
import { finishPhotoImport, PHOTO_SCOPES } from "@/lib/photo-import";
import { finishSsoSignIn } from "@/lib/sso-callback";

/**
 * Where Microsoft sends the browser back. The same four steps, in the same
 * order, as the Google callback (read its header for why the order is the
 * security): clear the one-time cookie, check `state`, exchange and check the
 * claims, then ask who this is.
 *
 * Step 3 has one more gate than Google's: `evaluateEntraIdentity` — the tenant
 * allowlist, the tenant-scoped issuer, no guests, and `xms_edov`, without which
 * a tenant admin could point a member's mail at somebody else's address. The
 * subject handed on is the Entra `oid`, stable across apps and renames.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  // A product's flow relayed through this callback (`integrations/relay.ts`): hand it on, touch nothing of Admin's.
  const relayed = relayForward(process.env, request.url);
  if (relayed) return NextResponse.redirect(relayed, 302);
  const url = new URL(request.url);
  const store = await cookies();

  // Step 1.
  const stored = unpackOauthState(store.get(OAUTH_COOKIE)?.value);
  store.delete(OAUTH_COOKIE);

  const back = (path: string) => NextResponse.redirect(appUrl(path));

  const config = entraConfig();
  if (!config) return back("/signin?error=not_configured");
  // Switched off by the Owner (Sign-in → Ways to sign in): a hand-made link gets no further than the hidden button.
  if (!(await providerOpen(db, "entra"))) return back("/signin?error=not_configured");

  if (url.searchParams.get("error")) return back(stored?.purpose === "photo" ? "/profile?photo=cancelled" : "/signin?error=cancelled");

  // Step 2. A cookie from a Google start carries no verifier, so it cannot
  // complete a Microsoft callback either.
  if (!stored?.verifier || !statesMatch(stored.state, url.searchParams.get("state"))) {
    return back("/signin?error=state_mismatch");
  }

  const code = url.searchParams.get("code");
  if (!code) return back("/signin?error=no_code");

  // Step 3.
  const exchange = await exchangeEntraCode(config, code, {
    verifier: stored.verifier,
    nonce: stored.nonce,
    // The photo import asked Microsoft for `User.Read` as well; the token then carries it.
    ...(stored.purpose === "photo" ? { extraScopes: PHOTO_SCOPES } : {}),
  });
  if (!exchange.ok) {
    console.warn(`[signin] entra exchange failed: ${exchange.failure} — ${exchange.detail}`);
    return back(`/signin?error=${exchange.failure}`);
  }

  // The profile page's photo import stops here: it signs nobody in, so whose tenant the picture came from does
  // not matter (`lib/photo-import.ts`).
  if (stored.purpose === "photo") return finishPhotoImport(stored, { microsoftToken: exchange.accessToken });

  const decision = evaluateEntraIdentity(exchange.claims, config.allowedTenants);
  if (!decision.ok || !decision.subject) {
    // One code for every refusal, as `EntraRejection` intends: the page must
    // not tell a stranger which tenants exist. The reason goes to the log.
    console.warn(
      `[signin] entra refused: ${decision.ok ? "token carried no oid or sub" : `${decision.reason} — ${decision.detail}`}`,
    );
    return back("/signin?error=microsoft_refused");
  }

  // Step 4.
  return finishSsoSignIn(
    request,
    { provider: "entra", subject: decision.subject, email: decision.email, name: decision.name, picture: null },
    stored.next,
    stored.invite,
  );
}
