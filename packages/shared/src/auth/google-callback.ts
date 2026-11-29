import type { OauthState } from "./oauth-state-cookie.ts";
import { exchangeGoogleCode, statesMatch, type GoogleOidcConfig, type OidcIdentity } from "./oidc.ts";
import { evaluateSsoIdentity } from "./sso.ts";

export type GoogleCallbackResult =
  | { ok: true; identity: OidcIdentity; email: string; name: string | null }
  | { ok: false; redirect: string };

/**
 * Verifies a Google sign-in callback: state before code, then the exchange and
 * claims, then the domain allowlist. The route clears the one-time cookie first.
 */
export async function verifyGoogleCallback(input: {
  params: URLSearchParams;
  stored: OauthState | null;
  config: GoogleOidcConfig | null;
  allowedDomains: () => string[];
}): Promise<GoogleCallbackResult> {
  const { params, stored, config } = input;
  if (!config) return { ok: false, redirect: "/login?error=not_configured" };
  if (params.get("error")) return { ok: false, redirect: "/login?error=cancelled" }; // they pressed cancel

  // No stored state means unverifiable, which is a refusal.
  if (!stored || !statesMatch(stored.state, params.get("state"))) {
    return { ok: false, redirect: "/login?error=failed" };
  }
  const code = params.get("code");
  if (!code) return { ok: false, redirect: "/login?error=failed" };

  const exchange = await exchangeGoogleCode(config, code, { nonce: stored.nonce });
  if (!exchange.ok) {
    // Google's error text goes to the log, never to the page.
    console.warn(`[sso] google exchange failed: ${exchange.failure} — ${exchange.detail}`);
    return {
      ok: false,
      redirect: exchange.failure === "email_unverified" ? "/login?error=refused" : "/login?error=failed",
    };
  }

  const decision = evaluateSsoIdentity(exchange.identity, input.allowedDomains());
  if (!decision.ok) {
    // Log the domain, not the address.
    console.warn(`[sso] refused ${decision.reason} for @${exchange.identity.email.split("@")[1] ?? "?"}`);
    return { ok: false, redirect: "/login?error=refused" };
  }

  return { ok: true, identity: exchange.identity, email: decision.email, name: decision.name };
}
