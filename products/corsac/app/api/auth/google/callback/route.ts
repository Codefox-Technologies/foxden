import { cookies } from "next/headers";
import { verifyGoogleCallback } from "@codefox/shared/auth/google-callback.ts";
import { reportIdentityLink } from "@/lib/access/link";
import { setSessionCookie } from "@/lib/auth/cookies";
import { unpackOauthState } from "@codefox/shared/auth/oauth-state-cookie.ts";
import { OAUTH_COOKIE } from "@/lib/auth/oauth-cookie";
import { clientIp } from "@/lib/auth/request-guard";
import { createSession } from "@/lib/auth/session";
import { findOrCreateSsoUser } from "@/lib/auth/sso";
import { allowedEmailDomains, env, googleOidcConfig } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { urlOn } from "@codefox/shared/http/base-path.ts";

/**
 * Where Google sends the browser back.
 *
 * One purpose, deliberately: Fennec's shared callback branches sign-in vs
 * Gmail-consent on a signed `state.flow`. Corsac has no integrations flow and
 * this callback stays one thing.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const store = await cookies();

  // Step 1. Read it, then delete it, before any branch below can return early.
  const stored = unpackOauthState(store.get(OAUTH_COOKIE)?.value);
  store.delete(OAUTH_COOKIE);

  const back = (path: string) => Response.redirect(urlOn(env().BASE_URL, path), 303);

  const verified = await verifyGoogleCallback({
    params: url.searchParams,
    stored,
    config: googleOidcConfig(),
    allowedDomains: allowedEmailDomains,
  });
  if (!verified.ok) return back(verified.redirect);

  const user = await findOrCreateSsoUser(db, { email: verified.email, name: verified.name });
  // Before first boot only SEED_OWNER_EMAIL gets in (`@codefox/shared/auth/first-owner`), and nobody else is made.
  if ("refuse" in user) return back(`/login?error=${user.refuse}`);
  // A deactivated account gets the same single refusal every other rejection
  // gets — SSO must not be a way around the switch (0010).
  if (user.deactivatedAt) {
    console.warn(`[sso] refused deactivated account`);
    return back("/login?error=refused");
  }
  const { token } = await createSession(db, user.id, {
    ip: clientIp(request),
    userAgent: request.headers.get("user-agent") ?? undefined,
  });
  await setSessionCookie(token);
  // Best-effort, awaited under its own 2s budget: the console re-emits the
  // grant against this user id, which is what makes a grant minted before the
  // account existed reach this product at all.
  await reportIdentityLink({ provider: "google", subject: verified.identity.subject }, user.id);
  return back("/documents");
}
