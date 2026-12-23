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
 * Not Auth.js's Microsoft provider, which accepts any token Microsoft issues for the registration. The shared
 * flow requires the token's own tenant as issuer, refuses guests and needs `xms_edov`, or a member of any
 * directory could sign in as an address it does not own.
 * A tenant on `ENTRA_ALLOWED_TENANTS` admits its members; anyone else must pass `isDomainAllowed` and then
 * `admitIdentity`, as a Google address does. `AUTH_MICROSOFT_TENANT` only narrows the authority: it admits
 * nobody by itself.
 */

export const MICROSOFT_OAUTH_COOKIE = "arctic_microsoft_oauth";
/** Where to land after sign-in: a same-origin path only. */
export const MICROSOFT_RETURN_COOKIE = "arctic_microsoft_return";

type Env = Record<string, string | undefined>;

export interface MicrosoftSignIn {
  config: EntraConfig;
  /** `ENTRA_ALLOWED_TENANTS`: a member of one is admitted outright. */
  listedTenants: string[];
}

/**
 * Null while the door is off or `APP_URL` is unset, so every caller fails closed. The redirect URI comes from
 * `APP_URL`, never from the request's Host, and must be registered on the Entra app as a Web redirect URI.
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

export function beginMicrosoftSignIn(setup: MicrosoftSignIn): { authorizeUrl: string; stateCookie: string } {
  const request = entraAuthorizeRequest(setup.config);
  return {
    authorizeUrl: request.url,
    stateCookie: packEntraState({ state: request.state, verifier: request.verifier, nonce: request.nonce }),
  };
}

/** The sign-in page has words for these (`app/signin/SignInForm.tsx`). */
type MicrosoftSignInError = "Configuration" | "AccessDenied" | "MicrosoftAuth";

export type MicrosoftCallbackResult =
  | { ok: true; session: SessionCookie; redirectTo: string }
  | { ok: false; error: MicrosoftSignInError };

export interface MicrosoftCallbackDeps {
  setup: MicrosoftSignIn | null;
  exchange: (config: EntraConfig, code: string, stored: EntraOauthState) => Promise<EntraExchangeResult>;
  /** `addressAdmitted`: the allowlist, unless admission is by invitation. */
  domainAllowed: (email: string) => boolean;
  admit: (identity: AdmissionIdentity, reportLink: (userId: string) => Promise<void>) => Promise<Admission>;
  /** `subject` is the identity's `oid`. */
  reportIdentityLink: (subject: string, userId: string) => Promise<void>;
  mint: (user: AppUser) => Promise<SessionCookie>;
}

/**
 * The order matters: Microsoft's refusal, `state` before the code, the exchange (audience, expiry, nonce), the
 * account checks, admission, the session. Microsoft's words go to the log, never the page.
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
  // `tenantListed` is also true for the pinned tenant; only one on the real list admits outright.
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
