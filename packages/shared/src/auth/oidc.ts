/**
 * Google sign-in as a plain authorization-code exchange, for products that own a
 * server-side session table (Fennec, the auth console) — `next-auth.ts` would give
 * them a second, disagreeing session. Decides nothing (tenancy does) and stores
 * nothing (state/nonce are the caller's to persist).
 */

const AUTHORIZE_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";

const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"] as const;

/** Sign-in only: Gmail/Calendar scopes belong to Fennec's separate integrations consent. */
export const SIGNIN_SCOPES = ["openid", "email", "profile"] as const;

export interface GoogleOidcConfig {
  clientId: string;
  clientSecret: string;
  /** Must match a registered redirect URI byte for byte. */
  redirectUri: string;
}

/** `subject` is the identity; `email` can change. Stores key on `(provider, subject)`. */
export interface OidcIdentity {
  provider: "google";
  subject: string;
  email: string;
  /** Absent is not verified: tenancy trusts the domain half of the address. */
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
  /** Workspace `hd` claim. Never the tenancy key. */
  hostedDomain: string | null;
  /** `auth_time` (seconds since the epoch): when the person last actually signed in to Google, sent when `maxAge`
   * was asked for. Null when absent — a step-up that needs a fresh sign-in must refuse it, never assume it. */
  authTime?: number | null;
}

/**
 * `state` defeats CSRF, `nonce` defeats ID-token replay; both single-use. Store in a
 * short-lived httpOnly `SameSite=Lax` cookie (Strict withholds it on the cross-site
 * callback GET) and delete on read, success or not.
 */
export interface AuthorizationRequest {
  url: string;
  state: string;
  nonce: string;
}

export interface AuthorizationRequestOptions {
  loginHint?: string;
  /** `login` asks for the password again (a step-up); Google documents `none`, `consent` and `select_account`. */
  prompt?: "none" | "consent" | "select_account" | "login";
  /** OIDC `max_age` in seconds: sign in again unless the last sign-in is this recent; asks for `auth_time` back. */
  maxAge?: number;
  /** UX hint Google does not enforce — never a substitute for checking claims. */
  hostedDomain?: string;
  randomValue?: () => string;
}

/** WebCrypto, not `node:crypto`, so this module runs on Edge. */
function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

/** Caller must persist state and nonce before redirecting; a callback with nothing to compare is refused. */
export function newAuthorizationRequest(
  config: GoogleOidcConfig,
  options: AuthorizationRequestOptions = {},
): AuthorizationRequest {
  const random = options.randomValue ?? randomToken;
  const state = random();
  const nonce = random();

  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: SIGNIN_SCOPES.join(" "),
    state,
    nonce,
    // No refresh token: a stored credential with no reader is pure risk.
    access_type: "online",
    include_granted_scopes: "false",
  });
  if (options.loginHint) params.set("login_hint", options.loginHint);
  if (options.prompt) params.set("prompt", options.prompt);
  if (options.maxAge !== undefined) params.set("max_age", String(Math.max(0, Math.floor(options.maxAge))));
  if (options.hostedDomain) params.set("hd", options.hostedDomain);

  return { url: `${AUTHORIZE_ENDPOINT}?${params}`, state, nonce };
}

/** Constant-time comparison. */
export function statesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  // Two absent values are never a match, or a stateless callback would pass.
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export type ExchangeFailure =
  | "code_rejected"
  | "malformed_token"
  | "claims_rejected"
  | "email_unverified"
  /** Retryable, unlike a refusal. */
  | "network_error";

export type ExchangeResult =
  | { ok: true; identity: OidcIdentity }
  | { ok: false; failure: ExchangeFailure; detail: string };

export interface ExchangeOptions {
  nonce: string;
  fetchImpl?: typeof fetch;
  now?: Date;
  clockToleranceSeconds?: number;
}

/**
 * Exchange an authorization code for the caller's identity. Never throws.
 *
 * The ID token signature is not verified: in the code flow it arrives over a direct
 * TLS POST (OIDC Core §3.1.3.7 cl. 6). Claims are still checked. A token that came
 * from a browser (implicit, One Tap) MUST be JWKS-verified — do not reuse this.
 */
export async function exchangeGoogleCode(
  config: GoogleOidcConfig,
  code: string,
  options: ExchangeOptions,
): Promise<ExchangeResult> {
  const doFetch = options.fetchImpl ?? fetch;

  let response: Response;
  try {
    response = await doFetch(TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: config.redirectUri,
        grant_type: "authorization_code",
      }).toString(),
    });
  } catch (error) {
    return {
      ok: false,
      failure: "network_error",
      detail: error instanceof Error ? error.message : "token endpoint unreachable",
    };
  }

  if (!response.ok) {
    // Google's error body has no PII and tells a stale code from a wrong redirect URI.
    const body = await response.text().catch(() => "");
    return {
      ok: false,
      failure: "code_rejected",
      detail: `token endpoint returned ${response.status}: ${body.slice(0, 300)}`,
    };
  }

  let payload: { id_token?: unknown };
  try {
    payload = (await response.json()) as { id_token?: unknown };
  } catch {
    return { ok: false, failure: "malformed_token", detail: "token response was not JSON" };
  }

  if (typeof payload.id_token !== "string") {
    return { ok: false, failure: "malformed_token", detail: "token response carried no id_token" };
  }

  const claims = decodeIdTokenClaims(payload.id_token);
  if (!claims) {
    return { ok: false, failure: "malformed_token", detail: "id_token payload did not decode" };
  }

  return identityFromClaims(claims, config, options);
}

/** Optional at parse; an absent claim must fail a check, never satisfy one. */
export interface IdTokenClaims {
  iss?: unknown;
  aud?: unknown;
  sub?: unknown;
  exp?: unknown;
  nonce?: unknown;
  email?: unknown;
  email_verified?: unknown;
  name?: unknown;
  picture?: unknown;
  hd?: unknown;
  auth_time?: unknown;
}

/** Decodes WITHOUT verifying — see {@link exchangeGoogleCode} before using on browser-sourced tokens. */
export function decodeIdTokenClaims(idToken: string): IdTokenClaims | null {
  const parts = idToken.split(".");
  if (parts.length !== 3) return null;
  try {
    const json = new TextDecoder().decode(base64UrlDecode(parts[1]!));
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as IdTokenClaims;
  } catch {
    return null;
  }
}

function identityFromClaims(
  claims: IdTokenClaims,
  config: GoogleOidcConfig,
  options: ExchangeOptions,
): ExchangeResult {
  const reject = (detail: string): ExchangeResult => ({
    ok: false,
    failure: "claims_rejected",
    detail,
  });

  if (typeof claims.iss !== "string" || !GOOGLE_ISSUERS.includes(claims.iss as never)) {
    return reject(`unexpected iss: ${String(claims.iss)}`);
  }

  // Catches a token minted for a different Codefox OAuth client.
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.some((a) => a === config.clientId)) {
    return reject("id_token aud does not match this OAuth client");
  }

  // Required, not optional-if-present: replay protection can't depend on the attacker.
  if (typeof claims.nonce !== "string" || !statesMatch(claims.nonce, options.nonce)) {
    return reject("id_token nonce did not match this login attempt");
  }

  const now = (options.now ?? new Date()).getTime() / 1000;
  const tolerance = options.clockToleranceSeconds ?? 60;
  // Written so a NaN `exp` denies (`exp < now` would accept).
  if (typeof claims.exp !== "number" || !(claims.exp + tolerance > now)) {
    return reject("id_token is expired or carries no exp");
  }

  if (typeof claims.sub !== "string" || claims.sub.length === 0) {
    return reject("id_token carries no sub");
  }
  if (typeof claims.email !== "string" || claims.email.length === 0) {
    return reject("id_token carries no email");
  }

  // Strict `!== true`: `"true"` and `1` are not verified.
  if (claims.email_verified !== true) {
    return {
      ok: false,
      failure: "email_unverified",
      detail: "google reports this address as unverified",
    };
  }

  return {
    ok: true,
    identity: {
      provider: "google",
      subject: claims.sub,
      email: claims.email.trim().toLowerCase(),
      emailVerified: true,
      name: typeof claims.name === "string" && claims.name ? claims.name : null,
      picture: typeof claims.picture === "string" && claims.picture ? claims.picture : null,
      hostedDomain: typeof claims.hd === "string" && claims.hd ? claims.hd : null,
      authTime: typeof claims.auth_time === "number" && Number.isFinite(claims.auth_time) ? claims.auth_time : null,
    },
  };
}

// base64url without node:crypto, so this module loads on Edge.

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
