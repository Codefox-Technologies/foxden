/**
 * The assertion wire contract: shapes and closed code lists, no runtime dependency.
 * Constants are contract terms, not knobs.
 */

// Type-only: events.ts imports zod, and this subpath's only runtime dep is jose (pinned by assertion-client.test.ts).
import type { AppId } from "../contracts/events.ts";

export const ASSERTION_ALG = "EdDSA" as const;

export const ASSERTION_TYP = "JWT" as const;

/** Not an option: a per-consumer skew is a per-consumer security level. */
export const ASSERTION_CLOCK_SKEW_SECONDS = 60;

/** Policy ceiling on `exp - iat`, distinct from expiry; caps a leaked assertion's damage. */
export const ASSERTION_MAX_LIFETIME_SECONDS = 120;

export const ASSERTION_MAX_BYTES = 8192;

/** Bounds how long a key removed from the JWKS is still accepted. */
export const JWKS_CACHE_MAX_AGE_MS = 300_000;

/** Unknown-`kid` re-fetch floor, so forged tokens can't amplify requests at the auth service. */
export const JWKS_COOLDOWN_MS = 30_000;

export const ASSERTION_HTTP_TIMEOUT_MS = 5_000;

/**
 * Suite sign-out (OpenID Connect Back-Channel Logout 1.0, amendment S3 of the assertion contract). When a
 * browser signs out of Admin, or of any product through Admin, Admin POSTs `logout_token=<jwt>` to each
 * product that browser's Admin session signed into, at {@link BACKCHANNEL_LOGOUT_PATH} beside its callback.
 * The token is signed with the assertion keys but carries its own `typ`, so neither verifier accepts the
 * other's token.
 */
export const LOGOUT_TOKEN_TYP = "logout+jwt" as const;
/** The one event a logout token carries, as the spec names it. */
export const BACKCHANNEL_LOGOUT_EVENT = "http://schemas.openid.net/event/backchannel-logout" as const;
/** A logout token lives at most this long; the product refuses one older. */
export const LOGOUT_TOKEN_MAX_LIFETIME_SECONDS = 120;
/** Where a product hears a sign-out: its callback's sibling. */
export const BACKCHANNEL_LOGOUT_PATH = "/api/auth/codefox/backchannel-logout" as const;
/** The callback path every estate client registers (Admin's `estateClients`). */
export const CODEFOX_CALLBACK_PATH = "/api/auth/codefox/callback" as const;

/** `app` is `string`, not `AppId`, to avoid a zod value import; `role` is the target app's own word (G8). */
export interface AssertionGrant {
  app: string;
  role: string;
}

/** Single-use, audience-bound, ≤120s proof to start a session — never persisted, logged or forwarded. */
export interface AssertionClaims {
  iss: string;
  aud: AppId;
  sub: string;
  exp: number;
  iat: number;
  /** Replay key: single-use bookkeeping keys on this, never the token string. */
  jti: string;
  email: string;
  name: string | null;
  /** Authoritative; never re-derive the org from the email domain (G9). */
  orgId: string;
  app_user_id: string | null;
  app_role: string;
  grants: readonly AssertionGrant[];
  /**
   * The suite session this sign-in belongs to (OpenID Connect `sid`), absent from an issuer that sends
   * none (an Admin from before amendment S3, Foxden Cloud). A product keeps it on the session it mints, so
   * a logout token naming it ends exactly that browser's session.
   */
  sid?: string | null;
  /**
   * When the person last actually signed in to the issuer, in seconds (OpenID Connect `auth_time`, amendment
   * S4). Absent from an issuer that does not record it. A step-up accepts only a recent one and refuses an
   * absent one: it never assumes a fresh sign-in.
   */
  auth_time?: number;
}

/** Closed: a refusal carries a code only — never a claim, the token, or a library message. */
export const ASSERTION_REJECT_CODES = [
  "malformed",
  "alg_not_pinned",
  "crit_unsupported",
  "typ_mismatch",
  "kid_unknown",
  "jwks_unavailable",
  "signature_invalid",
  "iss_mismatch",
  "aud_mismatch",
  "expired",
  "iat_in_future",
  "lifetime_too_long",
  "claims_invalid",
  /** Never a pass. */
  "verify_failed",
] as const;

export type AssertionRejectCode = (typeof ASSERTION_REJECT_CODES)[number];

/** Closed allowlist of `/api/token` refusals, so a compromised endpoint can't inject log text. */
export const TOKEN_REFUSAL_CODES = [
  "unknown_client",
  "redirect_uri_mismatch",
  "pkce_required",
  "pkce_method_unsupported",
  "pkce_verifier_mismatch",
  "code_unknown",
  "code_expired",
  "code_replayed",
  "aud_mismatch",
  "identity_suspended",
  "org_suspended",
  "no_grant",
  "cross_org_app",
  "rate_limited",
  "server_error",
] as const;

export type TokenRefusalCode = (typeof TOKEN_REFUSAL_CODES)[number];

export const ASSERTION_TRANSPORT_CODES = [
  "transport_error",
  "http_error",
  "response_invalid",
  "link_not_configured",
] as const;

export type AssertionTransportCode = (typeof ASSERTION_TRANSPORT_CODES)[number];

export type AssertionErrorCode = AssertionRejectCode | TokenRefusalCode | AssertionTransportCode;

/** Unions, not exceptions: a thrown error is how claim content reaches a log. */
export type VerifyResult =
  | { ok: true; claims: AssertionClaims }
  | { ok: false; code: AssertionErrorCode };

export type RedeemResult =
  | { ok: true; claims: AssertionClaims; expiresIn: number }
  | { ok: false; code: AssertionErrorCode };

export type ReportLinkResult = { ok: true } | { ok: false; code: AssertionErrorCode };

export interface ReportLinkInput {
  identityId: string;
  externalUserId: string;
}

export interface AssertionClientOptions {
  /** Trailing slash trimmed; the trimmed value is what `iss` must equal. */
  issuer: string;
  appId: AppId;
  clientId?: string;
  linkSecret?: string;
  jwksUri?: string;
  fetchImpl?: typeof fetch;
  clock?: () => Date;
  /**
   * The JWS `typ` this client accepts; defaults to the sign-in assertion's
   * `JWT`. A different token class (the suite MCP gateway's per-call token)
   * passes its own, so neither can ever be verified as the other. A list
   * accepts any one of the spellings, exact match, for a class that renamed
   * its value (the suite token did) and must take both while the
   * older spelling can still be in flight.
   */
  typ?: string | readonly string[];
}

export interface LogoutVerifierOptions {
  issuer: string;
  appId: AppId;
  jwksUri?: string;
  fetchImpl?: typeof fetch;
  clock?: () => Date;
}

/** A checked logout token: the suite session it ends, and its single-use key. Never the token itself. */
export type LogoutTokenResult =
  | { ok: true; sid: string; jti: string; sub: string | null; exp: number }
  | { ok: false; code: AssertionErrorCode };

export interface AssertionClient {
  redeem(code: string, codeVerifier: string): Promise<RedeemResult>;
  verify(jws: string): Promise<VerifyResult>;
  reportLink(input: ReportLinkInput): Promise<ReportLinkResult>;
}
