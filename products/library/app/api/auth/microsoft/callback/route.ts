import { cookies } from "next/headers";
import { evaluateEntraIdentity, exchangeEntraCode, unpackEntraState } from "@codefox/shared/auth/entra.ts";
import { statesMatch } from "@codefox/shared/auth/oidc.ts";
import { clearedReturnCookieOptions, safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { ENTRA_OAUTH_COOKIE, SSO_RETURN_COOKIE, signInDoors } from "@/lib/auth/codefox";
import { signIn } from "@/lib/auth/cookies";
import { findOrCreateSsoUser } from "@/lib/auth/provision";
import { entraConfig, env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";

/**
 * Where Microsoft sends the browser back, in the order the other legs use: clear the one-time cookie,
 * state before code, the exchange (audience, expiry, nonce), the account check (tenant list when set,
 * no guests, `xms_edov`), and only then a person (admitted as a Google one is: an organisation that
 * holds the address's domain), a session and the page `?next=` named.
 * Microsoft's own words go to the log, never the page.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const store = await cookies();
  const stored = unpackEntraState(store.get(ENTRA_OAUTH_COOKIE)?.value);
  store.delete(ENTRA_OAUTH_COOKIE);
  const back = (path: string) => Response.redirect(new URL(path, env().BASE_URL), 303);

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
  const tenant = evaluateEntraIdentity(exchanged.claims, config.allowedTenants);
  if (!tenant.ok) {
    console.warn(`[entra-sso] refused (${tenant.reason}): ${tenant.detail}`);
    return back("/login?error=refused");
  }
  const user = await findOrCreateSsoUser(getDb(), { email: tenant.email, name: tenant.name });
  if ("refuse" in user) return back(`/login?error=${user.refuse}`);
  if (user.deactivatedAt) return back("/login?error=account_disabled");
  await signIn(user, request);
  // Re-validated: it came back from a cookie the browser held.
  const requested = safeReturnPath(store.get(SSO_RETURN_COOKIE)?.value);
  store.set(SSO_RETURN_COOKIE, "", clearedReturnCookieOptions(env().BASE_URL.startsWith("https")));
  return back(requested ?? "/");
}
