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
import { foldSignInRoleFromAdmin } from "@/lib/people-fold";
import type { AppUser } from "@/lib/tenancy";

/**
 * Arctic's leg of central sign-in through Codefox Auth — the same PKCE flow
 * Fennec, Corsac and Pampas run, from the same shared client, ending in the
 * one thing that differs here: an Auth.js session.
 *
 * **Why a leg and not an Auth.js provider.** Codefox Auth's `/api/token`
 * speaks JSON and returns a signed *assertion* verified against the issuer's
 * JWKS, not an OAuth access token; Auth.js posts a form and expects the
 * latter, with no hook to change the request. Registering it as a provider
 * would mean teaching the issuer a second wire format for one consumer.
 * Running the suite's own leg and minting the session ourselves costs three
 * files and keeps the issuer's contract at one.
 *
 * **Why minting the session here is safe.** Auth.js v5 JWT sessions are a
 * JWE the app encrypts with `(AUTH_SECRET, cookie name)`; `encode` from
 * `next-auth/jwt` is the public API for that and the e2e harness has minted
 * sessions this way since it existed (`e2e/global-setup.ts`). The `jwt`
 * callback in `auth.ts` re-resolves `userId` / `orgId` / `role` from the
 * database by `token.email` on every read and applies the console's
 * revocation and the org's deactivation, so a session minted here is
 * governed by exactly the checks a Google one is, from its first request.
 *
 * What is deliberately not here: the domain allowlist. Codefox Auth refused
 * anyone without a live `recall` grant before we ever saw a code, and that
 * grant is the estate's admission decision — the same reasoning Fennec's
 * callback records. `admitIdentity` still applies the console's revocation
 * and the org's own deactivation, as it does for Google.
 */

export const CODEFOX_OAUTH_COOKIE = "arctic_codefox_oauth";
/** Where to land after sign-in, stashed by the start route. Same-origin path
 *  only — the MCP consent page parks people here and wants them back. */
export const CODEFOX_RETURN_COOKIE = "arctic_codefox_return";

const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // Auth.js's default, and what `jwt` assumes.

export interface CodefoxAuthConfig {
  issuer: string;
  clientId: "recall";
  redirectUri: string;
}

type Env = Record<string, string | undefined>;

/**
 * Null when this box does not sign in through Codefox Auth, so every caller
 * fails closed. The redirect URI is derived from `APP_URL`, never from a
 * request Host — a Host-derived redirect is an attacker-chosen one — and
 * must equal the one admin registered for the `recall` client byte for byte
 * (`products/admin/apps/auth/src/modules/oidc/clients.ts`).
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

/** Whether cookies are `Secure` — read off the public origin, like Corsac and
 *  Pampas, since Arctic has no NODE_ENV-keyed config of its own. */
export function secureCookies(env: Env = process.env): boolean {
  return appBase(env).startsWith("https://");
}

export const codefoxCookieOptions = (env: Env = process.env) => options(secureCookies(env));
export const clearedCodefoxCookieOptions = (env: Env = process.env) => clearedOptions(secureCookies(env));

/** The shared assertion client bound to this app. `linkSecret` is the feed
 *  secret the estate already provisions, as in Fennec; without it `redeem`
 *  still works and `reportLink` refuses as `link_not_configured`. */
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

/** Start of the flow: the authorize URL plus the state cookie value to set. */
export function beginCodefoxSignIn(config: CodefoxAuthConfig): { authorizeUrl: string; stateCookie: string } {
  const { state, verifier, challenge } = newPkce();
  return {
    authorizeUrl: buildAuthorizeUrl(config, { state, challenge }),
    stateCookie: packCodefoxState({ state, verifier }),
  };
}

/**
 * Auth.js's session cookie name follows the same rule Auth.js applies:
 * `__Secure-` prefixed exactly when cookies are secure. The salt MUST equal
 * the cookie name — Auth.js HKDF-derives the JWE key from (secret, salt) — so
 * getting this wrong is not a subtle bug but a session nobody can read.
 */
export function sessionCookieName(env: Env = process.env): string {
  return secureCookies(env) ? "__Secure-authjs.session-token" : "authjs.session-token";
}

export interface SessionCookie {
  name: string;
  value: string;
  options: ReturnType<typeof sessionCookieOptions> & { maxAge: number };
}

/**
 * The Auth.js session for a user this leg has admitted. `codefoxSid` is the assertion's suite session: a suite
 * sign-out that names it ends this session (`lib/codefox-signout.ts`).
 */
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
      // What `jwt` would set on its first pass; set now so the very first
      // request after the redirect sees a complete session.
      userId: user.id,
      orgId: user.orgId,
      role: user.role,
      // When this session signed in: a suite sign-out broadcast (lib/suite.ts)
      // or a later password change (lib/session-refresh.ts) ends it.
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

/** Error codes the sign-in page renders (`app/signin/SignInForm.tsx`). */
export type CodefoxSignInError = "Configuration" | "AccessDenied" | "CodefoxAuth";

/** The suite's refusal reasons, in the words Arctic's sign-in page already prints. */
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
  /** The access runtime's `refreshNow`: run after an accepted link, before admission decides. */
  refreshAccess: () => Promise<void>;
  /**
   * While Codefox Admin manages people (`PEOPLE_MANAGED_BY=admin`): apply the
   * assertion's `app_role` to the admitted user's row, returning the role now
   * on it, or null when nothing was applied (`lib/people-fold.ts`).
   */
  foldRole: (userId: string, appRole: string | null | undefined) => Promise<AppUser["role"] | null>;
}

/**
 * The callback, as a function of its inputs so the order of checks is
 * testable without a request:
 *
 *   1. The route clears the one-time cookie on every path before calling this.
 *   2. `verifyCodefoxCallback` (shared): admin's refusal, `state` before the
 *      code (login-CSRF), redeem + assertion verification, `jti` replay.
 *   3. Provision, link, and apply the console's and the org's refusals —
 *      `admitIdentity`, which reports the link *before* refusing (a refused
 *      person is still a linked one), which is why this is not the shared
 *      `completeCodefoxSignIn` (that links only an admitted user).
 *   4. Mint this app's own session — admin is never on the request path again.
 */
export async function completeCodefoxCallback(
  input: { params: URLSearchParams; stored: CodefoxOauthState | null; returnTo: string | undefined },
  deps: CodefoxCallbackDeps,
): Promise<CodefoxCallbackResult> {
  const verified = await verifyCodefoxCallback({ params: input.params, stored: input.stored, client: deps.client });
  if (!verified.ok) return { ok: false, error: SIGN_IN_ERROR[verified.reason] };
  const { client, claims } = verified;

  const admission = await deps.admit({ email: claims.email, name: claims.name, orgId: claims.orgId }, async (userId) => {
    const link = await client.reportLink({ identityId: claims.sub, externalUserId: userId });
    if (!link.ok) console.warn(`[codefox-sso] link report failed: ${link.code}`);
    // Admin re-emitted the grant against `userId` before answering. Fold it, or the decision `admit` makes next
    // refuses a granted person's first sign-in until the next poll (`completeCodefoxSignIn`'s `refreshAccess`).
    else await deps.refreshAccess();
  });
  if (!admission.ok) return { ok: false, error: SIGN_IN_ERROR.account_disabled };

  // Admin mode only (the dep does nothing otherwise, and never for Foxden
  // Cloud's issuer): the role Admin granted becomes the row's, through the
  // People setters, so the last-admin rule holds. Minted with it, so the
  // first request already carries it.
  const folded = await deps.foldRole(admission.user.id, claims.app_role);
  const user = folded ? { ...admission.user, role: folded } : admission.user;

  return {
    ok: true,
    session: await deps.mint(user, claims.sid ?? null),
    redirectTo: safeReturnPath(input.returnTo) ?? "/",
  };
}

/** The production wiring of {@link completeCodefoxCallback}. */
export function codefoxCallbackDeps(env: Env = process.env): CodefoxCallbackDeps {
  return {
    client: codefoxAuthClient(env),
    admit: admitIdentity,
    mint: (user, codefoxSid) => mintSessionCookie(user, env, codefoxSid ?? null),
    refreshAccess: refreshAccessNow,
    foldRole: foldSignInRoleFromAdmin,
  };
}
