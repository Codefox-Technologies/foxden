import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db/client";
import { statesMatch } from "@codefox/shared/auth/oidc.ts";
import { evaluateSsoIdentity, type SsoDecision } from "@codefox/shared/auth/sso.ts";
import { clearedReturnCookieOptions, safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { allowedEmailDomains, env, features } from "@/config/env";
import { clientIp } from "@/lib/client-ip";
import { getAllowedUser, setSessionCookie } from "@/lib/session";
import { clearedGoogleCookieOptions, GOOGLE_OAUTH_COOKIE } from "@/modules/auth/google-cookie";
import { createSession, findOrCreateSsoUser } from "@/modules/auth/service";
import { signInDoors } from "@/modules/auth/sign-in-doors";
import { googleOwnsAddress, oidcIdentity } from "@/modules/auth/sso";
import { reportIdentityLink } from "@/modules/access/link";
import { saveConnection } from "@/modules/integrations/google/connection";
import {
  claimsFromIdToken,
  emailFromIdToken,
  exchangeCode,
  verifyState,
} from "@/modules/integrations/google/oauth";
import { invalidateCachePrefix } from "@/modules/integrations/google/signals";

export const runtime = "nodejs";

/**
 * Shared OAuth callback for both Google flows.
 *
 * One redirect URI serves sign-in and the Gmail/Calendar grant, so the signed
 * state decides which path runs. Sharing the URI keeps the Cloud Console to a
 * single entry per product, and means a domain move never leaves one of two
 * near-identical URIs behind.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const params = req.nextUrl.searchParams;
  const state = verifyState(params.get("state"));
  const code = params.get("code");

  if (!state || !code) {
    const settingsUrl = `${env().APP_ORIGIN}/settings/integrations`;
    return NextResponse.redirect(`${settingsUrl}?google=error`);
  }
  if (state.flow === "connect") return handleConnect(state.subject, code);
  // The nonce is spent whichever way the sign-in went, so it cannot be
  // replayed into a second one.
  const res = await handleLogin(req, state.subject, code);
  res.cookies.set(GOOGLE_OAUTH_COOKIE, "", clearedGoogleCookieOptions());
  return res;
}

/** Sign-in: prove identity, provision on first visit, then grant if we can. */
async function handleLogin(req: NextRequest, nonce: string, code: string): Promise<NextResponse> {
  const loginUrl = `${env().APP_ORIGIN}/login`;
  // Shut whenever the start route is (`signInDoors`), as the Entra callback
  // is. Under Codefox Admin a login state minted before the door closed (by a
  // container still running an older start route, for fifteen minutes) would
  // otherwise sign somebody in past the grant Admin checks.
  if (!signInDoors().google) return NextResponse.redirect(`${loginUrl}?error=sso_unavailable`);
  // Only the browser that started this sign-in may finish it: the start route
  // left the state's nonce in its cookie.
  if (!statesMatch(req.cookies.get(GOOGLE_OAUTH_COOKIE)?.value, nonce)) {
    return NextResponse.redirect(`${loginUrl}?error=failed`);
  }
  try {
    const tokens = await exchangeCode(code);
    const claims = claimsFromIdToken(tokens.id_token);
    const decision: SsoDecision = claims
      ? evaluateSsoIdentity(oidcIdentity(claims), allowedEmailDomains())
      : { ok: false, reason: "unverified_email" };
    // Refused by its domain alone, a verified address may still be one this
    // instance knows — a member, an invitation, the first owner — so it goes on
    // to `findOrCreateSsoUser`, which makes nobody new of it (FNC-95). Only where
    // Google answers for the address (a Workspace or Gmail account): anywhere
    // else a personal Google account opened years ago on a work address would
    // let its holder back in after leaving.
    const knownOnly =
      !decision.ok && decision.reason === "domain_not_allowed" && googleOwnsAddress(claims);
    if (!decision.ok && !knownOnly) {
      // Distinct codes rather than one "denied": the login page renders a
      // specific "you don't have access" message per reason, so a Workspace
      // outsider is told why instead of guessing at a generic error.
      console.warn(`google sso refused: ${decision.reason}`);
      return NextResponse.redirect(`${loginUrl}?error=${decision.reason}`);
    }

    // Both ways here hold a verified identity: `domain_not_allowed` comes only
    // after the claims were read and found verified.
    const identity = decision.ok ? decision : claims!;
    const user = await db.transaction((tx) => findOrCreateSsoUser(tx, identity, "google_sso", knownOnly));
    if (!user && knownOnly) {
      // No account, invitation or owner rule let the address in (or its
      // account is switched off): the domain's refusal stands, as it always did.
      console.warn("google sso refused: domain_not_allowed");
      return NextResponse.redirect(`${loginUrl}?error=domain_not_allowed`);
    }
    if (!user) {
      // Account exists (email matched) but is disabled. Told apart from a
      // Workspace-domain refusal so an admin hears "ask to be re-enabled"
      // rather than "use your Workspace account", which would send them
      // straight back through the same denied flow.
      return NextResponse.redirect(`${loginUrl}?error=account_disabled`);
    }

    // Storing the Gmail/Calendar grant is best-effort. Google only returns a
    // refresh token on first authorization, and `prompt=select_account` keeps
    // later sign-ins silent, so a returning user often arrives without one.
    // Authentication already succeeded — failing the login here would lock
    // people out over an integration detail. Settings → Integrations offers
    // an explicit re-connect (which forces consent) when this does not land.
    // Sign-in only stores nothing: its grant can read no mail, so there is
    // nothing worth keeping.
    if (!features.googleSignInOnly()) {
      try {
        await db.transaction((tx) => saveConnection(tx, user.id, tokens, identity.email));
        invalidateCachePrefix(`signals:${user.id}:`);
      } catch (err) {
        console.warn(`google sso: identity ok, connection not stored: ${String(err)}`);
      }
    }

    // Best-effort report to the access-feed console: which Fennec user this
    // Google identity resolved to, so a grant made before the account existed
    // stops carrying a placeholder and starts matching a real row on the
    // feed. See modules/access/link.ts for why this never blocks sign-in.
    if (claims?.sub) {
      await reportIdentityLink({ provider: "google", subject: claims.sub }, user.id);
    }

    const token = await createSession(db, user.id, {
      ip: clientIp(req.headers),
      userAgent: req.headers.get("user-agent"),
    });
    await setSessionCookie(token);
    // Return to where the google/start route was told the person was headed —
    // a deep link or the MCP OAuth consent page. Re-validated: it came from a cookie.
    const ret = req.cookies.get("oauth_return")?.value;
    const res = NextResponse.redirect(`${env().APP_ORIGIN}${safeReturnPath(ret) ?? "/"}`);
    if (ret) res.cookies.set("oauth_return", "", clearedReturnCookieOptions(env().NODE_ENV === "production"));
    return res;
  } catch (err) {
    console.error("google sso callback failed:", err);
    return NextResponse.redirect(`${loginUrl}?error=failed`);
  }
}

/**
 * Connect: an already-signed-in user granting Gmail/Calendar access.
 *
 * The state names who asked, and only their own session may finish (one the
 * access feed still allows, as on every Google route): else a member could
 * send a colleague the consent link and keep the colleague's mailbox on their
 * own account. Not a door, so it works under Codefox Admin too; the session
 * cookie is SameSite=Lax, so it rides Google's redirect back.
 */
async function handleConnect(userId: string, code: string): Promise<NextResponse> {
  const settingsUrl = `${env().APP_ORIGIN}/settings/integrations`;
  try {
    if ((await getAllowedUser())?.id !== userId) {
      console.warn("google oauth callback refused: the browser is not the account that asked");
      return NextResponse.redirect(`${settingsUrl}?google=error`);
    }
    const tokens = await exchangeCode(code);
    const accountEmail = emailFromIdToken(tokens.id_token);
    await db.transaction((tx) => saveConnection(tx, userId, tokens, accountEmail));
    invalidateCachePrefix(`signals:${userId}:`);
    return NextResponse.redirect(`${settingsUrl}?google=connected`);
  } catch (err) {
    console.error("google oauth callback failed:", err);
    return NextResponse.redirect(`${settingsUrl}?google=error`);
  }
}
