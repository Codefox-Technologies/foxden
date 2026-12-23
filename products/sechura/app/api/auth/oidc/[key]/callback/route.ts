import { cookies } from "next/headers";
import { statesMatch } from "@codefox/shared/auth/oidc.ts";
import { recordSecurityEventNow } from "@/lib/audit/security";
import { providerDoorOpen } from "@/lib/auth/codefox";
import { requestMeta } from "@/lib/auth/cookies";
import { finishSignIn } from "@/lib/auth/finish";
import { loadIdentityProvider } from "@/lib/auth/identity-providers";
import { OAUTH_COOKIE, unpackWorkOauthState } from "@/lib/auth/oauth-cookie";
import { evaluateClaims, exchangeCode, isFreshAuth, oidcRedirectUri } from "@/lib/auth/oidc-provider";
import { reauthPath } from "@/lib/auth/reauth";
import { resolveSignIn } from "@/lib/auth/sign-in";
import { env } from "@/lib/config/env";
import { withCommandTx, withReadSnapshot } from "@/lib/db/tx";

export const dynamic = "force-dynamic";

/**
 * The order is the security of the flow: delete the one-time cookie first, check state before the code,
 * exchange (iss/aud/exp/nonce), apply the claim policy, then link. Provider detail goes to the log, never to
 * the page.
 */
export async function GET(request: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const url = new URL(request.url);
  const store = await cookies();
  const stored = unpackWorkOauthState(store.get(OAUTH_COOKIE)?.value);
  store.delete(OAUTH_COOKIE);
  const back = (path: string) => Response.redirect(new URL(path, env().BASE_URL), 303);

  const provider = await withReadSnapshot((tx) => loadIdentityProvider(tx, key));
  if (!provider || !provider.enabled || !providerDoorOpen(provider.kind)) return back("/login?error=not_configured");
  if (url.searchParams.get("error")) return back("/login?error=cancelled");
  if (!stored || stored.provider !== `oidc:${key}` || !statesMatch(stored.state, url.searchParams.get("state"))) return back("/login?error=failed");
  const code = url.searchParams.get("code");
  if (!code) return back("/login?error=failed");

  const exchange = await exchangeCode(provider, code, { redirectUri: oidcRedirectUri(key), verifier: stored.verifier, nonce: stored.nonce });
  if (!exchange.ok) {
    console.warn(`[sso] ${key} exchange failed: ${exchange.failure}: ${exchange.detail}`);
    return back("/login?error=failed");
  }
  if (stored.intent === "reauth" && !isFreshAuth(exchange.claims.auth_time)) {
    console.warn(`[sso] ${key} re-auth refused: auth_time missing or stale`);
    return back(reauthPath("error=stale", stored.next));
  }
  const verdict = evaluateClaims(provider, exchange.claims);
  // The provider proved who this is, and Sechura refused them: recorded (never the address). A
  // bad state or a failed exchange isn't, since anyone can send one.
  const refused = (reason: string) => recordSecurityEventNow({ kind: "sign_in.failed", channel: "ui", meta: requestMeta(request),
    detail: { method: provider.kind, provider: key, intent: stored.intent, reason } });
  if (!verdict.ok) {
    console.warn(`[sso] ${key} refused: ${verdict.detail}`);
    await refused("claims");
    return back("/login?error=refused");
  }
  const { emailVerified, domainAllowed, ...identity } = verdict.identity;
  const principalId = await withCommandTx((tx) => resolveSignIn(tx, identity, { emailVerified, domainAllowed, linkNeedsDomain: true }));
  if (!principalId) {
    console.warn(`[sso] ${key} refused: no linkable principal (verified=${emailVerified}, domain=${domainAllowed})`);
    await refused("no_account");
    return back("/login?error=refused");
  }
  return finishSignIn(request, principalId, provider.kind, stored.intent, stored.next);
}
