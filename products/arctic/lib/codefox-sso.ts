import { encode } from "next-auth/jwt";
import { createAssertionClient } from "@codefox/shared/assertions/client";
import type { AssertionClient } from "@codefox/shared/assertions";
import {
  buildAuthorizeUrl,
  clearedCodefoxCookieOptions as clearedOptions,
  codefoxCookieOptions as options,
  newPkce,
  packCodefoxState,
  type CodefoxOauthState,
} from "@codefox/shared/auth/codefox-client";
import { verifyCodefoxCallback, type CodefoxRefusal } from "@codefox/shared/auth/codefox-callback.ts";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { sessionCookieOptions } from "@codefox/shared/auth/session-cookie.ts";
import { refreshAccessNow } from "@/lib/access";
import { admitIdentity, type Admission, type AdmissionIdentity } from "@/lib/admission";
import { appBase, codefoxConfigured } from "@/lib/deployment";
import { foldSignInRoleFromAdmin, syncPeopleFromAdmin } from "@/lib/people-fold";
import type { AppUser } from "@/lib/tenancy";

/**
 * A leg of its own, not an Auth.js provider: Codefox Auth returns a signed assertion, which Auth.js cannot
 * read. The session is minted with `next-auth/jwt`, and the `jwt` callback re-reads user, org and role from
 * the database, so it gets the same checks as a Google one. The domain allowlist is deliberately not applied:
 * a live `recall` grant already admitted the person.
 */

export const CODEFOX_OAUTH_COOKIE = "arctic_codefox_oauth";
/** Where to land after sign-in: a same-origin path only. */
export const CODEFOX_RETURN_COOKIE = "arctic_codefox_return";

const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // Auth.js's default, and what `jwt` assumes.

export interface CodefoxAuthConfig {
  issuer: string;
  clientId: "recall";
  redirectUri: string;
}

type Env = Record<string, string | undefined>;

/**
 * Null when this box does not sign in through Codefox Auth, so every caller fails closed. The redirect URI
 * comes from `APP_URL`, never from the request's Host, which an attacker can choose, and must equal the one
 * Admin registered for `recall` byte for byte.
 */
export function codefoxAuthConfig(env: Env = process.env): CodefoxAuthConfig | null {
  if (!codefoxConfigured(env)) return null;
  const base = appBase(env);
  if (!base) return null;
  return {
    issuer: env.CODEFOX_AUTH_ISSUER!.trim().replace(/\/+$/, ""),
    clientId: "recall",
    redirectUri: `${base}/api/auth/codefox/callback`,
  };
}

export function secureCookies(env: Env = process.env): boolean {
  return appBase(env).startsWith("https://");
}

export const codefoxCookieOptions = (env: Env = process.env) => options(secureCookies(env));
export const clearedCodefoxCookieOptions = (env: Env = process.env) => clearedOptions(secureCookies(env));

/** Without the feed secret `redeem` still works and `reportLink` refuses as `link_not_configured`. */
export function codefoxAuthClient(env: Env = process.env): AssertionClient | null {
  const config = codefoxAuthConfig(env);
  if (!config) return null;
  return createAssertionClient({
    issuer: config.issuer,
    appId: "recall",
    clientId: config.clientId,
    linkSecret: env.CODEFOX_AUTH_FEED_SECRET,
  });
}

export function beginCodefoxSignIn(config: CodefoxAuthConfig): { authorizeUrl: string; stateCookie: string } {
  const { state, verifier, challenge } = newPkce();
  return {
    authorizeUrl: buildAuthorizeUrl(config, { state, challenge }),
    stateCookie: packCodefoxState({ state, verifier }),
  };
}

/**
 * Auth.js's own rule: `__Secure-` exactly when cookies are secure. The salt must equal the cookie name,
 * because the key is derived from (secret, salt): otherwise nobody can read the session.
 */
export function sessionCookieName(env: Env = process.env): string {
  return secureCookies(env) ? "__Secure-authjs.session-token" : "authjs.session-token";
}

export interface SessionCookie {
  name: string;
  value: string;
  options: ReturnType<typeof sessionCookieOptions> & { maxAge: number };
}

/** `codefoxSid` is the assertion's suite session: a suite sign-out that names it ends this session. */
export async function mintSessionCookie(user: AppUser, env: Env = process.env, codefoxSid: string | null = null): Promise<SessionCookie> {
  const secret = env.AUTH_SECRET ?? env.NEXTAUTH_SECRET;
  if (!secret) throw new Error("codefox-sso: AUTH_SECRET is required to mint a session");
  const name = sessionCookieName(env);
  const value = await encode({
    token: {
      sub: user.id,
      email: user.email,
      name: user.name ?? null,
      picture: user.image ?? null,
      // What `jwt` would set on its first pass, so the first request after the redirect sees a complete session.
      userId: user.id,
      orgId: user.orgId,
      role: user.role,
      // A suite sign-out or a later password change is compared with this and ends the session.
      authedAt: Date.now(),
      ...(codefoxSid ? { codefoxSid } : {}),
    },
    secret,
    salt: name,
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
  return {
    name,
    value,
    options: { ...sessionCookieOptions(secureCookies(env)), maxAge: SESSION_MAX_AGE_SECONDS },
  };
}

/** The sign-in page has words for these (`app/signin/SignInForm.tsx`). */
type CodefoxSignInError = "Configuration" | "AccessDenied" | "CodefoxAuth";

const SIGN_IN_ERROR: Record<CodefoxRefusal, CodefoxSignInError> = {
  not_configured: "Configuration",
  refused: "AccessDenied",
  failed: "CodefoxAuth",
  account_disabled: "AccessDenied",
};

export type CodefoxCallbackResult =
  | { ok: true; session: SessionCookie; redirectTo: string }
  | { ok: false; error: CodefoxSignInError };

export interface CodefoxCallbackDeps {
  client: AssertionClient | null;
  admit: (identity: AdmissionIdentity, reportLink: (userId: string) => Promise<void>) => Promise<Admission>;
  mint: (user: AppUser, codefoxSid?: string | null) => Promise<SessionCookie>;
  /** Run after an accepted link, before admission decides. */
  refreshAccess: () => Promise<void>;
  /** Run when somebody is refused at the door. */
  syncPeople: () => Promise<unknown>;
  /** Null when nothing was applied. Only with `PEOPLE_MANAGED_BY=admin`. */
  foldRole: (userId: string, appRole: string | null | undefined) => Promise<AppUser["role"] | null>;
}

/**
 * The order matters: `state` is checked before the code (login CSRF), then the assertion and its `jti` replay,
 * then `admitIdentity`, which reports the link before refusing (a refused person is still a linked one), and
 * only then the session. The route clears the one-time cookie on every path first.
 */
export async function completeCodefoxCallback(
  input: { params: URLSearchParams; stored: CodefoxOauthState | null; returnTo: string | undefined },
  deps: CodefoxCallbackDeps,
): Promise<CodefoxCallbackResult> {
  const verified = await verifyCodefoxCallback({ params: input.params, stored: input.stored, client: deps.client });
  if (!verified.ok) return { ok: false, error: SIGN_IN_ERROR[verified.reason] };
  const { client, claims } = verified;

  const admit = () => deps.admit({ email: claims.email, name: claims.name, orgId: claims.orgId }, async (userId) => {
    const link = await client.reportLink({ identityId: claims.sub, externalUserId: userId });
    if (!link.ok) console.warn(`[codefox-sso] link report failed: ${link.code}`);
    // Folds in the grant Admin just re-emitted, or `admit` would refuse a granted person's first sign-in until the
    // next poll.
    else await deps.refreshAccess();
  });
  let admission = await admit();
  if (!admission.ok) {
    await deps.syncPeople();
    admission = await admit();
  }
  if (!admission.ok) return { ok: false, error: SIGN_IN_ERROR.account_disabled };

  // Admin mode only. Goes through the People setters, so the last-admin rule holds, and before minting, so the
  // first request carries the role.
  const folded = await deps.foldRole(admission.user.id, claims.app_role);
  const user = folded ? { ...admission.user, role: folded } : admission.user;

  return {
    ok: true,
    session: await deps.mint(user, claims.sid ?? null),
    redirectTo: safeReturnPath(input.returnTo) ?? "/",
  };
}

export function codefoxCallbackDeps(env: Env = process.env): CodefoxCallbackDeps {
  return {
    client: codefoxAuthClient(env),
    admit: admitIdentity,
    mint: (user, codefoxSid) => mintSessionCookie(user, env, codefoxSid ?? null),
    refreshAccess: refreshAccessNow,
    syncPeople: syncPeopleFromAdmin,
    foldRole: foldSignInRoleFromAdmin,
  };
}
