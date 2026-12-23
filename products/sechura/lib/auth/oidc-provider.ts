import { createHash, randomBytes } from "node:crypto";
import { decodeIdTokenClaims, statesMatch } from "@codefox/shared/auth/oidc.ts";
import { env } from "@/lib/config/env";
import { DomainError } from "@/lib/core/errors";

/**
 * The ID token is not signature-checked: it arrives over the direct TLS code exchange that carries our
 * client secret (OIDC Core §3.1.3.7 cl. 6). Every claim is still checked. A token that came from a browser
 * must never reach this code.
 */
export type ProviderKind = "oidc" | "entra";

export interface OidcProvider {
  kind: ProviderKind;
  key: string;
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret: string;
  tenantId: string | null;
  allowedDomains: string[];
}

export const ENTRA_AUTHORITY = "https://login.microsoftonline.com";
export const entraIssuer = (tenantId: string) => `${ENTRA_AUTHORITY}/${tenantId}/v2.0`;
export const entraEndpoints = (tenantId: string) => ({
  authorizationEndpoint: `${ENTRA_AUTHORITY}/${tenantId}/oauth2/v2.0/authorize`,
  tokenEndpoint: `${ENTRA_AUTHORITY}/${tenantId}/oauth2/v2.0/token`,
});
export const oidcRedirectUri = (key: string) => `${env().BASE_URL}/api/auth/oidc/${key}/callback`;

/** Sign-in scopes only; logging somebody in never asks for API access. */
const SCOPES = "openid email profile";

export const randomSecret = () => randomBytes(32).toString("base64url");

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

export function authorizeUrl(
  p: OidcProvider,
  a: { redirectUri: string; state: string; nonce: string; verifier: string; reauth?: boolean },
): string {
  const params = new URLSearchParams({
    client_id: p.clientId,
    redirect_uri: a.redirectUri,
    response_type: "code",
    scope: SCOPES,
    state: a.state,
    nonce: a.nonce,
    code_challenge: pkceChallenge(a.verifier),
    code_challenge_method: "S256",
  });
  if (p.kind === "entra") params.set("response_mode", "query");
  // `max_age=0` makes the provider re-authenticate and report `auth_time`: a re-auth must not be a silent
  // SSO hop.
  if (a.reauth) {
    params.set("prompt", "login");
    params.set("max_age", "0");
  }
  return `${p.authorizationEndpoint}?${params}`;
}

/**
 * `prompt=login` is a request a provider may ignore; `auth_time` is its statement, so a re-auth without a
 * fresh, numeric one is refused.
 */
export function isFreshAuth(authTime: unknown, now: Date = new Date(), maxAgeSec = 300): boolean {
  const nowSec = now.getTime() / 1000;
  return typeof authTime === "number" && Number.isFinite(authTime) && nowSec - authTime <= maxAgeSec && authTime <= nowSec + 60;
}

export type ExchangeFailure = "code_rejected" | "malformed_token" | "claims_rejected" | "network_error";
export type ExchangeResult =
  | { ok: true; claims: Record<string, unknown> }
  | { ok: false; failure: ExchangeFailure; detail: string };

/** Never throws: a stale code is a retry, not a 500. */
export async function exchangeCode(
  p: OidcProvider,
  code: string,
  o: { redirectUri: string; verifier: string; nonce: string; fetchImpl?: typeof fetch; now?: Date; timeoutMs?: number },
): Promise<ExchangeResult> {
  const doFetch = o.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await doFetch(p.tokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: o.redirectUri,
        client_id: p.clientId,
        client_secret: p.clientSecret,
        code_verifier: o.verifier,
      }).toString(),
      signal: AbortSignal.timeout(o.timeoutMs ?? 15_000),
    });
  } catch (error) {
    return { ok: false, failure: "network_error", detail: error instanceof Error ? error.message : "token endpoint unreachable" };
  }
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    return { ok: false, failure: "code_rejected", detail: `token endpoint returned ${response.status}: ${body.slice(0, 300)}` };
  }
  let payload: { id_token?: unknown };
  try {
    payload = (await response.json()) as { id_token?: unknown };
  } catch {
    return { ok: false, failure: "malformed_token", detail: "token response was not JSON" };
  }
  if (typeof payload.id_token !== "string") return { ok: false, failure: "malformed_token", detail: "no id_token" };
  const claims = decodeIdTokenClaims(payload.id_token) as Record<string, unknown> | null;
  if (!claims) return { ok: false, failure: "malformed_token", detail: "id_token payload did not decode" };

  const reject = (detail: string): ExchangeResult => ({ ok: false, failure: "claims_rejected", detail });
  if (claims.iss !== p.issuer) return reject(`unexpected iss: ${String(claims.iss)}`);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(p.clientId)) return reject("id_token was minted for another client");
  const now = (o.now ?? new Date()).getTime() / 1000;
  // Written so a NaN or absent exp denies.
  if (typeof claims.exp !== "number" || !(claims.exp + 60 > now)) return reject("id_token is expired or has no exp");
  // Required, never optional-if-present: replay protection can't depend on the attacker.
  if (typeof claims.nonce !== "string" || !statesMatch(claims.nonce, o.nonce)) return reject("nonce did not match this login attempt");
  return { ok: true, claims };
}

export interface AssertedIdentity {
  issuer: string;
  subject: string;
  email: string;
  name: string | null;
  /** The provider asserts the person controls this address (`email_verified`, or Entra's `xms_edov`). */
  emailVerified: boolean;
  /** The address's domain is one this provider row vouches for (`allowed_domains`). */
  domainAllowed: boolean;
}
export type ClaimsDecision =
  | { ok: true; identity: AssertedIdentity }
  | { ok: false; reason: "not_allowed"; detail: string };

function address(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
}

/**
 * An unverified address is not refused here: an identity already linked by (issuer, subject) still signs
 * in, and `resolveSignIn` never lets an unverified address link to, or create, a principal.
 */
export function evaluateClaims(p: OidcProvider, claims: Record<string, unknown>): ClaimsDecision {
  const refuse = (detail: string): ClaimsDecision => ({ ok: false, reason: "not_allowed", detail });
  const name = typeof claims.name === "string" && claims.name.trim() ? claims.name.trim() : null;
  let subject: string;
  let email: string | null;
  let emailVerified: boolean;

  if (p.kind === "entra") {
    const tid = typeof claims.tid === "string" ? claims.tid.trim().toLowerCase() : "";
    if (!tid || tid !== p.tenantId) return refuse(`tenant ${tid || "(absent)"} is not this provider's`);
    if (claims.iss !== entraIssuer(tid)) return refuse("iss and tid disagree");
    // A B2B guest carries our tid while belonging to another directory.
    if (claims.acct === 1) return refuse("guest account (acct=1)");
    if (typeof claims.idp === "string" && claims.idp.trim() && claims.idp.trim() !== claims.iss) {
      return refuse("federated or guest account (idp differs from iss)");
    }
    // The nOAuth control: Microsoft asserts xms_edov only when the tenant proved
    // it owns the mail domain; `email` alone is an editable directory attribute.
    emailVerified = claims.xms_edov === true;
    email = address(claims.email) ?? address(claims.preferred_username);
    // oid is immutable across the tenant; sub is per-app.
    subject = (typeof claims.oid === "string" && claims.oid.trim()) || (typeof claims.sub === "string" && claims.sub.trim()) || "";
  } else {
    // Strict `=== true`: "true" and 1 are not verified.
    emailVerified = claims.email_verified === true;
    email = address(claims.email);
    subject = typeof claims.sub === "string" ? claims.sub.trim() : "";
  }
  if (!subject) return refuse("no subject");
  if (!email) return refuse("no usable address");
  const domain = email.split("@")[1]!;
  return { ok: true, identity: { issuer: p.issuer, subject, email, name, emailVerified, domainAllowed: p.allowedDomains.includes(domain) } };
}

/** Runs once, when an admin configures the provider, not on the login path. */
export async function discoverOidc(
  issuer: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ authorizationEndpoint: string; tokenEndpoint: string }> {
  let doc: Record<string, unknown>;
  try {
    const res = await fetchImpl(`${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(10_000), redirect: "error" });
    if (!res.ok) throw new Error(`status ${res.status}`);
    doc = (await res.json()) as Record<string, unknown>;
  } catch (e) {
    throw new DomainError("validation", "Couldn't read the provider's discovery document.", { field: "issuer", detail: String(e) });
  }
  // OIDC Discovery §4.3: the document's issuer must be exactly the one asked for.
  if (doc.issuer !== issuer) {
    throw new DomainError("validation", `The provider says its issuer is ${String(doc.issuer)}, not ${issuer}.`, { field: "issuer" });
  }
  const https = (v: unknown): v is string => typeof v === "string" && v.startsWith("https://");
  if (!https(doc.authorization_endpoint) || !https(doc.token_endpoint)) {
    throw new DomainError("validation", "The provider's endpoints must be https URLs.", { field: "issuer" });
  }
  return { authorizationEndpoint: doc.authorization_endpoint, tokenEndpoint: doc.token_endpoint };
}
