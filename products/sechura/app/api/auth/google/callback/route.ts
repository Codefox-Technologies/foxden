import { cookies } from "next/headers";
import { verifyGoogleCallback } from "@codefox/shared/auth/google-callback.ts";
import { recordSecurityEventNow } from "@/lib/audit/security";
import { signInDoors } from "@/lib/auth/codefox";
import { requestMeta } from "@/lib/auth/cookies";
import { finishSignIn } from "@/lib/auth/finish";
import { principalForGoogle } from "@/lib/auth/google";
import { OAUTH_COOKIE, unpackWorkOauthState } from "@/lib/auth/oauth-cookie";
import { isFreshAuth } from "@/lib/auth/oidc-provider";
import { reauthPath } from "@/lib/auth/reauth";
import { allowedEmailDomains, env, googleOidcConfig } from "@/lib/config/env";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const store = await cookies();
  // Read, then delete, before any branch can return early.
  const raw = unpackWorkOauthState(store.get(OAUTH_COOKIE)?.value);
  store.delete(OAUTH_COOKIE);
  const stored = raw?.provider === "google" ? raw : null;
  const back = (path: string) => Response.redirect(new URL(path, env().BASE_URL), 303);
  // A state minted before Codefox was switched on is refused too: the door is dark at both ends.
  if (!signInDoors().google) return back("/login?error=not_configured");

  const verified = await verifyGoogleCallback({ params: url.searchParams, stored, config: googleOidcConfig(), allowedDomains: () => allowedEmailDomains() });
  if (!verified.ok) return back(verified.redirect);
  const intent = stored!.intent;
  if (intent === "reauth" && !isFreshAuth(verified.identity.authTime)) {
    console.warn("[sso] google re-auth refused: auth_time missing or stale");
    return back(reauthPath("error=stale", stored!.next));
  }
  const principalId = await principalForGoogle(verified.identity, allowedEmailDomains());
  if (!principalId) {
    // Google proved who this is, and Sechura refused them: recorded (never the address). Bad states aren't, since anyone can send one.
    await recordSecurityEventNow({ kind: "sign_in.failed", channel: "ui", meta: requestMeta(request), detail: { method: "google", intent, reason: "no_account" } });
    return back("/login?error=refused");
  }
  // Before first boot, anybody but SEED_OWNER_EMAIL: `setup_required`, and nothing is made.
  if (typeof principalId !== "string") return back(`/login?error=${principalId.refuse}`);
  return finishSignIn(request, principalId, "google", intent, stored!.next);
}
