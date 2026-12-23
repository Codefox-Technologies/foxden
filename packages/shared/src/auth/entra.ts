import { createHash, randomBytes } from "node:crypto";
import { decodeIdTokenClaims } from "./oidc.ts";

/**
 * Microsoft Entra ID sign-in.
 * `organizations`, never `common`: `common` admits personal accounts, whose shared tenant id no allowlist would
 * name.
 * `xms_edov` is required, and absent is a refusal. Products key an account on its email, and Entra's `email` is a
 * mutable directory attribute, so an allowed tenant could set a member's `mail` to somebody else's address and
 * sign in AS them (nOAuth). Microsoft asserts `xms_edov` only for a domain the tenant proved it owns. It is opt-in
 * per app registration.
 * A tenant on `ENTRA_ALLOWED_TENANTS` admits its members outright; any other verified account meets the product's
 * own rule for a verified Google address (`tenantListed` says which).
 */

/** Constants, not discovery: one fewer network hop on a login path. */
const AUTHORITY = "https://login.microsoftonline.com";
/** Work and school accounts only, never `common`. */
const TENANT_SEGMENT = "organizations";

/**
 * With exactly one allowed tenant its id goes in the path, so Microsoft refuses an outsider at its own page. With
 * several, the `tid` check decides; it runs either way.
 */
function segment(allowedTenants: string[]): string {
  return allowedTenants.length === 1 ? allowedTenants[0]! : TENANT_SEGMENT;
}

const authorizeEndpoint = (allowedTenants: string[]) =>
  `${AUTHORITY}/${segment(allowedTenants)}/oauth2/v2.0/authorize`;
const tokenEndpoint = (allowedTenants: string[]) =>
  `${AUTHORITY}/${segment(allowedTenants)}/oauth2/v2.0/token`;

/** Sign-in scopes only. Asking for a mailbox here would make a declined mailbox read as a failed login. */
export const ENTRA_SIGNIN_SCOPES = ["openid", "email", "profile"] as const;

export interface EntraConfig {
  clientId: string;
  clientSecret: string;
  /** Must match a redirect URI on the app registration, byte for byte. */
  redirectUri: string;
  /**
   * Directory (tenant) ids whose members join outright. Empty: none is, and the product's rule for a verified
   * address decides.
   */
  allowedTenants: string[];
}

/**
 * Carried across the redirect in one httpOnly cookie, single use. `state` defeats CSRF, `nonce` ID-token replay,
 * `verifier` is the PKCE secret.
 */
export interface EntraOauthState {
  state: string;
  verifier: string;
  nonce: string;
}

export interface EntraAuthorizeRequest extends EntraOauthState {
  url: string;
}

/** `"select_account"` asks for the account picker; `"login"` asks for the credential again (a step-up). */
export function entraAuthorizeRequest(
  config: EntraConfig,
  options: { extraScopes?: readonly string[]; prompt?: "select_account" | "login" } = {},
): EntraAuthorizeRequest {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
  const state = randomBytes(32).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");

  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    response_mode: "query",
    scope: entraScope(options.extraScopes),
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...(options.prompt ? { prompt: options.prompt } : {}),
  });
  return { url: `${authorizeEndpoint(config.allowedTenants)}?${params}`, state, verifier, nonce };
}

/** `extra` is for a feature's own consent (a photo import). Sign-in itself never passes any. */
function entraScope(extra: readonly string[] = []): string {
  const out: string[] = [...ENTRA_SIGNIN_SCOPES];
  for (const scope of extra) if (!out.includes(scope)) out.push(scope);
  return out.join(" ");
}

export function packEntraState(value: EntraOauthState): string {
  return JSON.stringify(value);
}

/**
 * Refuses anything that is not three non-empty strings: a `{state:null}` must not become a state a comparison
 * would accept.
 */
export function unpackEntraState(raw: string | undefined): EntraOauthState | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const { state, verifier, nonce } = parsed as Record<string, unknown>;
    if (typeof state !== "string" || !state) return null;
    if (typeof verifier !== "string" || !verifier) return null;
    if (typeof nonce !== "string" || !nonce) return null;
    return { state, verifier, nonce };
  } catch {
    return null;
  }
}

/** `unknown` until a check narrows it: an absent claim must fail a check, never satisfy one by being `undefined`. */
export interface EntraClaims {
  iss?: unknown;
  aud?: unknown;
  sub?: unknown;
  exp?: unknown;
  nonce?: unknown;
  /** Directory (tenant) id. The identity that matters here. */
  tid?: unknown;
  /** Immutable object id within the tenant. Stable where `sub` is per-app. */
  oid?: unknown;
  email?: unknown;
  preferred_username?: unknown;
  name?: unknown;
  /** 0 = member of the tenant, 1 = guest. Optional. */
  acct?: unknown;
  /** The identity provider, when it is not the tenant itself (federated and guest accounts). */
  idp?: unknown;
  /** "Email domain owner verified": the tenant proved it owns this mail domain. Optional. */
  xms_edov?: unknown;
}

/**
 * The login page shows one message for all of these, so a stranger learns nothing about which tenants exist.
 * `detail` is for our logs.
 */
export type EntraRejection = "unverified_email" | "tenant_not_allowed";

export type EntraDecision =
  | {
      ok: true;
      email: string;
      name: string | null;
      tenantId: string;
      subject: string;
      /** True when `tenantId` is on the allowlist: its members join outright. False with an empty list. */
      tenantListed: boolean;
    }
  | { ok: false; reason: EntraRejection; detail: string };

/** `email`, else the UPN, which for a work account is an address. Anything without an `@` is refused. */
function addressFromClaims(claims: EntraClaims): string | null {
  for (const raw of [claims.email, claims.preferred_username]) {
    if (typeof raw !== "string") continue;
    const value = raw.trim().toLowerCase();
    if (value.includes("@") && !value.startsWith("@") && !value.endsWith("@")) return value;
  }
  return null;
}

/**
 * Four checks, all required:
 * 1. `tid` is on the allowlist, when there is one. With an empty list `tenantListed` is false and the caller's own
 * admission rule decides.
 * 2. `iss` is *that tenant's* issuer: a token whose `iss` and `tid` disagree was not minted for that directory.
 * 3. Not a guest: a B2B guest carries our `tid` while belonging to another directory. `acct` says so, or an `idp`
 * that differs from the issuer.
 * 4. `xms_edov` is true, so nobody signs in as somebody else's address. Absent is a refusal.
 */
export function evaluateEntraIdentity(
  claims: EntraClaims | null,
  allowedTenants: string[],
): EntraDecision {
  if (!claims) return { ok: false, reason: "unverified_email", detail: "no claims" };

  const tid = typeof claims.tid === "string" ? claims.tid.trim().toLowerCase() : "";
  if (!tid) return { ok: false, reason: "tenant_not_allowed", detail: "token carried no tid" };

  const allowed = allowedTenants.map((t) => t.trim().toLowerCase()).filter(Boolean);
  const tenantListed = allowed.includes(tid);
  if (allowed.length > 0 && !tenantListed) {
    return { ok: false, reason: "tenant_not_allowed", detail: `tenant ${tid} is not allowed` };
  }

  const iss = typeof claims.iss === "string" ? claims.iss.trim() : "";
  if (iss !== `${AUTHORITY}/${tid}/v2.0`) {
    return { ok: false, reason: "tenant_not_allowed", detail: `iss ${iss || "(absent)"} is not tenant ${tid}` };
  }

  if (claims.acct === 1) {
    return { ok: false, reason: "tenant_not_allowed", detail: "guest account (acct=1)" };
  }
  if (typeof claims.idp === "string" && claims.idp.trim() && claims.idp.trim() !== iss) {
    return { ok: false, reason: "tenant_not_allowed", detail: "federated or guest account (idp differs from iss)" };
  }

  // Closes nOAuth. Absent is a refusal: treating "not configured" as fine would switch the control off exactly where
  // nobody set it up.
  if (claims.xms_edov !== true) {
    return {
      ok: false,
      reason: "unverified_email",
      detail:
        claims.xms_edov === undefined
          ? "no xms_edov claim — add the optional claim to the app registration"
          : "xms_edov is not true",
    };
  }

  const email = addressFromClaims(claims);
  if (!email) {
    return { ok: false, reason: "unverified_email", detail: "token carried no usable address" };
  }

  const subject =
    (typeof claims.oid === "string" && claims.oid.trim()) ||
    (typeof claims.sub === "string" && claims.sub.trim()) ||
    "";
  const name = typeof claims.name === "string" && claims.name.trim() ? claims.name.trim() : null;

  return { ok: true, email, name, tenantId: tid, subject, tenantListed };
}

export type EntraExchangeFailure =
  /** Microsoft refused the code — expired, already used, or not ours. */
  | "code_rejected"
  /** The token response was missing an `id_token`, or it did not parse. */
  | "malformed_token"
  /** `aud`, `exp` or `nonce` did not check out. */
  | "claims_rejected"
  /** The network call itself failed. Distinct from a refusal: retryable. */
  | "network_error";

export type EntraExchangeResult =
  | {
      ok: true;
      claims: EntraClaims;
      /** The Graph access token, when the flow asked for a Graph scope. Used once, at once, and never stored. */
      accessToken?: string;
    }
  | { ok: false; failure: EntraExchangeFailure; detail: string };

export interface EntraExchangeOptions {
  verifier: string;
  nonce: string;
  /** The same extra scopes the authorize request asked for, so the access token carries them. */
  extraScopes?: readonly string[];
  fetchImpl?: typeof fetch;
  now?: Date;
  clockToleranceSeconds?: number;
  timeoutMs?: number;
}

/**
 * The ID token's signature is not verified: it arrives over a direct TLS POST carrying our client secret, which
 * OpenID Connect Core 3.1.3.7 clause 6 permits. A token received from a browser MUST be verified against
 * Microsoft's JWKS: do not reuse this function for that.
 * Never throws: a stale code is a routine retry, not a 500.
 */
export async function exchangeEntraCode(
  config: EntraConfig,
  code: string,
  options: EntraExchangeOptions,
): Promise<EntraExchangeResult> {
  const doFetch = options.fetchImpl ?? fetch;

  let response: Response;
  try {
    response = await doFetch(tokenEndpoint(config.allowedTenants), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: config.redirectUri,
        grant_type: "authorization_code",
        code_verifier: options.verifier,
        scope: entraScope(options.extraScopes),
      }).toString(),
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    });
  } catch (error) {
    return {
      ok: false,
      failure: "network_error",
      detail: error instanceof Error ? error.message : "token endpoint unreachable",
    };
  }

  if (!response.ok) {
    // Tells a stale code from a wrong redirect URI. The request carried no user data, so the body carries none.
    const body = await response.text().catch(() => "");
    return {
      ok: false,
      failure: "code_rejected",
      detail: `token endpoint returned ${response.status}: ${body.slice(0, 300)}`,
    };
  }

  let payload: { id_token?: unknown; access_token?: unknown };
  try {
    payload = (await response.json()) as { id_token?: unknown; access_token?: unknown };
  } catch {
    return { ok: false, failure: "malformed_token", detail: "token response was not JSON" };
  }
  if (typeof payload.id_token !== "string") {
    return { ok: false, failure: "malformed_token", detail: "token response carried no id_token" };
  }

  const claims = decodeIdTokenClaims(payload.id_token) as EntraClaims | null;
  if (!claims) {
    return { ok: false, failure: "malformed_token", detail: "id_token payload did not decode" };
  }

  // `aud` may be a string or the single-element array the spec allows.
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(config.clientId)) {
    return { ok: false, failure: "claims_rejected", detail: "id_token was minted for another client" };
  }

  const nowSeconds = Math.floor((options.now ?? new Date()).getTime() / 1000);
  const tolerance = options.clockToleranceSeconds ?? 60;
  if (typeof claims.exp !== "number" || claims.exp + tolerance < nowSeconds) {
    return { ok: false, failure: "claims_rejected", detail: "id_token is expired or has no exp" };
  }

  if (typeof claims.nonce !== "string" || claims.nonce !== options.nonce) {
    return { ok: false, failure: "claims_rejected", detail: "nonce did not match this login attempt" };
  }

  return options.extraScopes?.length && typeof payload.access_token === "string" && payload.access_token
    ? { ok: true, claims, accessToken: payload.access_token }
    : { ok: true, claims };
}
