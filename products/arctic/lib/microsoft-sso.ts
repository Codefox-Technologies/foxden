import {
  entraAuthorizeRequest,
  evaluateEntraIdentity,
  exchangeEntraCode,
  packEntraState,
  type EntraConfig,
  type EntraExchangeResult,
  type EntraOauthState,
} from "@codefox/shared/auth/entra.ts";
import { statesMatch } from "@codefox/shared/auth/oidc.ts";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { reportIdentityLink } from "@/lib/access";
import { admitIdentity, type Admission, type AdmissionIdentity } from "@/lib/admission";
import { mintSessionCookie, type SessionCookie } from "@/lib/codefox-sso";
import { appBase, entraSignIn, signInPolicy } from "@/lib/deployment";
import { addressAdmitted } from "@/lib/email-domains";
import type { AppUser } from "@/lib/tenancy";

/**
 * Arctic's Microsoft door: the suite's Entra flow (`@codefox/shared/auth/entra`,
 * the one Library and Fennec run), ending in an Auth.js session minted the way
 * the Codefox leg mints one (`mintSessionCookie`).
 *
 * **Why not Auth.js's Microsoft Entra ID provider.** It would accept any token
 * Microsoft issues for the registration. The suite's rule is stricter, and the
 * strictness is the control: the issuer must be the token's own tenant, a B2B
 * guest is refused, and `xms_edov` must be true, or a member of any directory
 * could sign in as an address it does not own (`evaluateEntraIdentity`). The
 * shared flow carries all of that; one leg is two routes and this file.
 *
 * **Who gets in: Arctic's rule for a verified Google address.** A tenant on
 * `ENTRA_ALLOWED_TENANTS` admits its members outright, as a domain on
 * `ALLOWED_EMAIL_DOMAINS` does. Anyone else must pass `isDomainAllowed`, as a
 * Google address must (skipped under `ARCTIC_ADMISSION=members`, where an
 * invitation is the rule), and then `admitIdentity`: the same find-or-create,
 * invitation, console revocation and deactivation checks the Google leg runs.
 * `AUTH_MICROSOFT_TENANT` narrows the authority to that directory but is not
 * a list: it admits nobody by itself.
 *
 * Not reported to the console's subject link: that endpoint knows Google
 * subjects only. Best-effort there anyway; the link is made by address.
 */

export const MICROSOFT_OAUTH_COOKIE = "arctic_microsoft_oauth";
/** Where to land after sign-in, stashed by the start route. Same-origin path only. */
export const MICROSOFT_RETURN_COOKIE = "arctic_microsoft_return";

type Env = Record<string, string | undefined>;

export interface MicrosoftSignIn {
  config: EntraConfig;
  /** `ENTRA_ALLOWED_TENANTS`; a member of one of these is admitted outright. */
  listedTenants: string[];
}

/**
 * Null while the door is dark (no client pair, Codefox Auth in charge, the
 * playground) or `APP_URL` is unset, so every caller fails closed. The redirect
 * URI comes from `APP_URL`, never a request Host, and must be registered on
 * the Entra app as a Web redirect URI.
 */
export function microsoftSignIn(env: Env = process.env): MicrosoftSignIn | null {
  if (!signInPolicy(env).entra) return null;
  const registration = entraSignIn(env);
  const base = appBase(env);
  if (!registration || !base) return null;
  const { clientId, clientSecret, allowedTenants, pinnedTenant } = registration;
  return {
    config: {
      clientId,
      clientSecret,
      redirectUri: `${base}/api/auth/microsoft/callback`,
      allowedTenants: allowedTenants.length ? allowedTenants : pinnedTenant ? [pinnedTenant] : [],
    },
    listedTenants: allowedTenants,
  };
}

/** Start of the flow: Microsoft's URL plus the state cookie value to set. */
export function beginMicrosoftSignIn(setup: MicrosoftSignIn): { authorizeUrl: string; stateCookie: string } {
  const request = entraAuthorizeRequest(setup.config);
  return {
    authorizeUrl: request.url,
    stateCookie: packEntraState({ state: request.state, verifier: request.verifier, nonce: request.nonce }),
  };
}

/** Error codes the sign-in page renders (`app/signin/SignInForm.tsx`). */
export type MicrosoftSignInError = "Configuration" | "AccessDenied" | "MicrosoftAuth";

export type MicrosoftCallbackResult =
  | { ok: true; session: SessionCookie; redirectTo: string }
  | { ok: false; error: MicrosoftSignInError };

export interface MicrosoftCallbackDeps {
  setup: MicrosoftSignIn | null;
  exchange: (config: EntraConfig, code: string, stored: EntraOauthState) => Promise<EntraExchangeResult>;
  /** `addressAdmitted`: the allowlist, unless invite-only admission makes the invitation the rule. */
  domainAllowed: (email: string) => boolean;
  admit: (identity: AdmissionIdentity, reportLink: (userId: string) => Promise<void>) => Promise<Admission>;
  /** Tells Admin which Arctic user this Microsoft identity (its `oid`) is, as the Google leg does with its `sub`. */
  reportIdentityLink: (subject: string, userId: string) => Promise<void>;
  mint: (user: AppUser) => Promise<SessionCookie>;
}

/**
 * The callback, as a function of its inputs so the order of checks is testable
 * without a request: the route has already cleared the one-time cookie; then
 * Microsoft's own refusal, `state` before the code, the exchange (audience,
 * expiry, nonce), the account checks, Arctic's admission, and the session.
 * Microsoft's words go to the log, never the page.
 */
export async function completeMicrosoftCallback(
  input: { params: URLSearchParams; stored: EntraOauthState | null; returnTo: string | undefined },
  deps: MicrosoftCallbackDeps,
): Promise<MicrosoftCallbackResult> {
  const { setup } = deps;
  if (!setup) return { ok: false, error: "Configuration" };
  if (input.params.get("error")) return { ok: false, error: "MicrosoftAuth" };
  if (!input.stored || !statesMatch(input.stored.state, input.params.get("state"))) {
    return { ok: false, error: "MicrosoftAuth" };
  }
  const code = input.params.get("code");
  if (!code) return { ok: false, error: "MicrosoftAuth" };

  const exchanged = await deps.exchange(setup.config, code, input.stored);
  if (!exchanged.ok) {
    console.warn(`[microsoft-sso] exchange failed (${exchanged.failure}): ${exchanged.detail}`);
    return { ok: false, error: "MicrosoftAuth" };
  }
  const decision = evaluateEntraIdentity(exchanged.claims, setup.config.allowedTenants);
  if (!decision.ok) {
    console.warn(`[microsoft-sso] refused (${decision.reason}): ${decision.detail}`);
    return { ok: false, error: "AccessDenied" };
  }
  // `tenantListed` is also true for the pinned tenant standing in as the
  // authority; only a tenant on the real list admits outright.
  const listed = decision.tenantListed && setup.listedTenants.includes(decision.tenantId);
  if (!listed && !deps.domainAllowed(decision.email)) {
    console.warn("[microsoft-sso] refused: the address's domain is not allowed");
    return { ok: false, error: "AccessDenied" };
  }

  const admission = await deps.admit({ email: decision.email, name: decision.name, image: null }, (userId) =>
    decision.subject ? deps.reportIdentityLink(decision.subject, userId) : Promise.resolve(),
  );
  if (!admission.ok) return { ok: false, error: "AccessDenied" };
  return { ok: true, session: await deps.mint(admission.user), redirectTo: safeReturnPath(input.returnTo) ?? "/" };
}

/** The production wiring of {@link completeMicrosoftCallback}. */
export function microsoftCallbackDeps(env: Env = process.env): MicrosoftCallbackDeps {
  return {
    setup: microsoftSignIn(env),
    exchange: (config, code, stored) => exchangeEntraCode(config, code, { verifier: stored.verifier, nonce: stored.nonce }),
    domainAllowed: (email) => addressAdmitted(email, env),
    admit: admitIdentity,
    reportIdentityLink: (subject, userId) => reportIdentityLink(subject, userId, "entra"),
    mint: (user) => mintSessionCookie(user, env),
  };
}
