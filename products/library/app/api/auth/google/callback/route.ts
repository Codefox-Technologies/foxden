import { cookies } from "next/headers";
import { verifyGoogleCallback } from "@codefox/shared/auth/google-callback.ts";
import { unpackOauthState } from "@codefox/shared/auth/oauth-state-cookie.ts";
import { clearedReturnCookieOptions, safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { GOOGLE_OAUTH_COOKIE, SSO_RETURN_COOKIE, signInDoors } from "@/lib/auth/codefox";
import { signIn } from "@/lib/auth/cookies";
import { findOrCreateSsoUser } from "@/lib/auth/provision";
import { allowedEmailDomains, env, googleOidcConfig } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";

/** Where Google sends the browser back: state before code, the exchange, the domain allowlist, then a person, then `?next=`. */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const store = await cookies();
  const stored = unpackOauthState(store.get(GOOGLE_OAUTH_COOKIE)?.value);
  store.delete(GOOGLE_OAUTH_COOKIE);
  const back = (path: string) => Response.redirect(new URL(path, env().BASE_URL), 303);
  // Shut whenever the start route is: the state cookie is JSON anyone can write.
  if (!signInDoors().google) return back("/login?error=not_configured");

  const verified = await verifyGoogleCallback({ params: new URL(request.url).searchParams, stored, config: googleOidcConfig(), allowedDomains: () => allowedEmailDomains() });
  if (!verified.ok) return back(verified.redirect);
  const user = await findOrCreateSsoUser(getDb(), { email: verified.email, name: verified.name });
  // Refuse what provisioning refused, rather than handing a refusal a session.
  if ("refuse" in user) return back(`/login?error=${user.refuse}`);
  if (user.deactivatedAt) return back("/login?error=account_disabled");
  await signIn(user, request);
  // Re-validated: it came back from a cookie the browser held.
  const requested = safeReturnPath(store.get(SSO_RETURN_COOKIE)?.value);
  store.set(SSO_RETURN_COOKIE, "", clearedReturnCookieOptions(env().BASE_URL.startsWith("https")));
  return back(requested ?? "/");
}
