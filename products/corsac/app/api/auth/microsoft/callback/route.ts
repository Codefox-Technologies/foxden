import { cookies } from "next/headers";
import { evaluateEntraIdentity, exchangeEntraCode, unpackEntraState } from "@codefox/shared/auth/entra.ts";
import { statesMatch } from "@codefox/shared/auth/oidc.ts";
import { evaluateSsoIdentity } from "@codefox/shared/auth/sso.ts";
import { reportIdentityLink } from "@/lib/access/link";
import { signInDoors } from "@/lib/auth/codefox";
import { setSessionCookie } from "@/lib/auth/cookies";
import { ENTRA_OAUTH_COOKIE } from "@/lib/auth/oauth-cookie";
import { clientIp } from "@/lib/auth/request-guard";
import { createSession } from "@/lib/auth/session";
import { findOrCreateSsoUser } from "@/lib/auth/sso";
import { allowedEmailDomains, entraConfig, env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { urlOn } from "@codefox/shared/http/base-path.ts";

/**
 * Where Microsoft sends the browser back, in the Google leg's order: clear the
 * one-time cookie, state before code, the exchange (audience, expiry, nonce),
 * the account check (tenant-scoped issuer, no guests, `xms_edov`), and then
 * admission on Google's terms: a tenant on ENTRA_ALLOWED_TENANTS admits its
 * members, any other verified address must be on ALLOWED_EMAIL_DOMAINS, as a
 * Google address must. `xms_edov` proved the tenant owns the address's domain,
 * which is what `email_verified` proves for Google. Microsoft's own words go to
 * the log, never the page.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const store = await cookies();

  // Step 1. Read it, then delete it, before any branch below can return early.
  const stored = unpackEntraState(store.get(ENTRA_OAUTH_COOKIE)?.value);
  store.delete(ENTRA_OAUTH_COOKIE);

  const back = (path: string) => Response.redirect(urlOn(env().BASE_URL, path), 303);

  // Shut whenever the start route is: the state cookie is plain JSON, so a hand-made one must not get past a dark door.
  const config = entraConfig();
  if (!config || !signInDoors().entra) return back("/login?error=not_configured");
  if (params.get("error")) return back(params.get("error") === "access_denied" ? "/login?error=cancelled" : "/login?error=failed");
  if (!stored || !statesMatch(stored.state, params.get("state"))) return back("/login?error=failed");
  const code = params.get("code");
  if (!code) return back("/login?error=failed");

  const exchanged = await exchangeEntraCode(config, code, { verifier: stored.verifier, nonce: stored.nonce });
  if (!exchanged.ok) {
    console.warn(`[entra-sso] exchange failed (${exchanged.failure}): ${exchanged.detail}`);
    return back("/login?error=failed");
  }
  const decision = evaluateEntraIdentity(exchanged.claims, config.allowedTenants);
  if (!decision.ok) {
    console.warn(`[entra-sso] refused (${decision.reason}): ${decision.detail}`);
    return back("/login?error=refused");
  }
  if (!decision.tenantListed) {
    const byDomain = evaluateSsoIdentity(
      { email: decision.email, emailVerified: true, name: decision.name, hostedDomain: null },
      allowedEmailDomains(),
    );
    if (!byDomain.ok) {
      // Log the domain, not the address.
      console.warn(`[entra-sso] refused ${byDomain.reason} for @${decision.email.split("@")[1] ?? "?"}`);
      return back("/login?error=refused");
    }
  }

  const user = await findOrCreateSsoUser(db, { email: decision.email, name: decision.name });
  // Before first boot only SEED_OWNER_EMAIL gets in (`@codefox/shared/auth/first-owner`), and nobody else is made.
  if ("refuse" in user) return back(`/login?error=${user.refuse}`);
  // SSO must not be a way around the switch (0010).
  if (user.deactivatedAt) {
    console.warn(`[entra-sso] refused deactivated account`);
    return back("/login?error=refused");
  }
  const { token } = await createSession(db, user.id, {
    ip: clientIp(request),
    userAgent: request.headers.get("user-agent") ?? undefined,
  });
  await setSessionCookie(token);
  // As the Google leg reports its `sub`: Admin keys a Microsoft identity by its `oid`.
  await reportIdentityLink({ provider: "entra", subject: decision.subject }, user.id);
  return back("/documents");
}
