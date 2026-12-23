/**
 * The *connect* flow: a stored refresh token for later reads. Where tokens live is the product's
 * `OAuthTokenStore`. Sign-in is `auth/google-callback.ts` and `auth/entra.ts`; service accounts are `directory/`.
 * Config arrives as arguments, never `process.env`.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const GOOGLE_AUTHORIZE_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";

/** Signs a payload string; the codec is agnostic to how (HMAC with a product secret, usually). */
export type StateSigner = (payload: string) => string;

const b64url = (buf: Buffer): string => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** HMAC-SHA256 over the payload, base64url. */
export function hmacSigner(secret: string): StateSigner {
  return (payload) => b64url(createHmac("sha256", secret).update(payload).digest());
}

function sameSig(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** `base64url(JSON{...claims, t, n}).signature`: `t` is the issue time in ms, `n` a random nonce. */
export function signOAuthState(claims: Record<string, unknown>, sign: StateSigner, nonce: string): string {
  const payload = b64url(Buffer.from(JSON.stringify({ ...claims, t: Date.now(), n: nonce })));
  return `${payload}.${sign(payload)}`;
}

/** Null for a state that fails any check or is older than `maxAgeMs`: answer every cause the same way. */
export function verifyOAuthState(
  state: string | null | undefined,
  sign: StateSigner,
  maxAgeMs: number,
): Record<string, unknown> | null {
  if (!state || !state.includes(".")) return null;
  const [payload, sig] = state.split(".");
  if (!payload || !sig || !sameSig(sig, sign(payload))) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64").toString("utf8")) as Record<string, unknown>;
    if (typeof claims.t !== "number" || Date.now() - claims.t > maxAgeMs) return null;
    return claims;
  } catch {
    return null;
  }
}

export interface AuthorizeUrlInput {
  /** The provider's authorize endpoint. */
  endpoint: string;
  clientId: string;
  redirectUri: string;
  scopes: readonly string[];
  state: string;
  /** Anything else the provider takes (`access_type`, `prompt`, `include_granted_scopes`, `login_hint`). */
  extra?: Record<string, string>;
}

export function authorizeUrl(input: AuthorizeUrlInput): string {
  const params = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: input.scopes.join(" "),
    ...(input.extra ?? {}),
    state: input.state,
  });
  return `${input.endpoint}?${params.toString()}`;
}

export interface OAuthClient {
  /** Names the provider in errors: "Google", "Microsoft". */
  label: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret: string;
  /** Required for the code exchange; must match the authorize request byte for byte. */
  redirectUri?: string;
  /** A deadline for the token endpoint. Unset keeps the platform's default. */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export interface TokenSet {
  accessToken: string;
  /** Present on an exchange; on a refresh only when the provider rotates it (Entra does, Google does not). */
  refreshToken?: string;
  /** ISO time the access token lapses. */
  tokenExpiry: string;
  idToken?: string;
  /** What the provider actually granted, which can be less than was asked. */
  grantedScopes: string[];
}

/** The token endpoint refused, or answered nothing usable. `code` is the OAuth `error` field when it had one. */
export class OAuthTokenError extends Error {
  readonly label: string;
  readonly step: "exchange" | "refresh" | "app";
  readonly status: number;
  readonly body: string;
  readonly code: string | null;
  constructor(
    label: string,
    step: "exchange" | "refresh" | "app",
    status: number,
    body: string,
    code: string | null,
  ) {
    // Status leads because callers string-match it; the raw body follows because it carries Entra's AADSTS code.
    super(`${label} token ${step === "exchange" ? "exchange" : step === "refresh" ? "refresh" : "app grant"} failed (${status}): ${body}`);
    this.label = label;
    this.step = step;
    this.status = status;
    this.body = body;
    this.code = code;
    this.name = "OAuthTokenError";
  }
}

/**
 * Whether only a fresh consent can bring the connection back.
 * - `invalid_grant`: the grant is dead (Google and Entra).
 * - `interaction_required`: Entra asks for a person, which a background refresh can never satisfy.
 * - AADSTS 70000 bad grant, 70008 and 700082 inactivity, 50173 a password change, in case the error field says
 * something else.
 * A 5xx, a 429 or a network failure must NOT match: it would hide a working connection behind a reconnect banner.
 */
export function refreshNeedsReconnect(message: string): boolean {
  return /\binvalid_grant\b|\binteraction_required\b|AADSTS(?:70000|70008|700082|50173)\b/.test(message);
}

/** `refreshNeedsReconnect` for whatever was thrown. */
export function grantIsDead(err: unknown): boolean {
  if (err instanceof OAuthTokenError) return refreshNeedsReconnect(`${err.code ?? ""} ${err.body}`);
  return refreshNeedsReconnect(err instanceof Error ? err.message : String(err));
}

async function tokenRequest(client: OAuthClient, step: "exchange" | "refresh" | "app", params: Record<string, string>): Promise<TokenSet> {
  const doFetch = client.fetch ?? ((url, init) => fetch(url, init));
  const res = await doFetch(client.tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
    ...(client.timeoutMs ? { signal: AbortSignal.timeout(client.timeoutMs) } : {}),
  });
  const text = await res.text();
  let body: Record<string, unknown> | null = null;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = null;
  }
  if (!res.ok || !body || typeof body.access_token !== "string") {
    const code = typeof body?.error === "string" && /^[a-z_]{1,64}$/.test(body.error) ? body.error : null;
    throw new OAuthTokenError(client.label, step, res.status, text, code);
  }
  const expiresIn = typeof body.expires_in === "number" ? body.expires_in : 3600;
  return {
    accessToken: body.access_token,
    refreshToken: typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : undefined,
    tokenExpiry: new Date(Date.now() + expiresIn * 1000).toISOString(),
    idToken: typeof body.id_token === "string" ? body.id_token : undefined,
    grantedScopes: (typeof body.scope === "string" ? body.scope : "").split(/\s+/).filter(Boolean),
  };
}

/** Trade an authorization code for tokens. Whether a missing refresh token is an error is the product's call. */
export function exchangeCode(client: OAuthClient, code: string): Promise<TokenSet> {
  return tokenRequest(client, "exchange", {
    code,
    client_id: client.clientId,
    client_secret: client.clientSecret,
    redirect_uri: client.redirectUri ?? "",
    grant_type: "authorization_code",
  });
}

/** Trade a refresh token for a fresh access token. Throws `OAuthTokenError`. */
export function refreshAccessToken(client: OAuthClient, refreshToken: string): Promise<TokenSet> {
  return tokenRequest(client, "refresh", {
    refresh_token: refreshToken,
    client_id: client.clientId,
    client_secret: client.clientSecret,
    grant_type: "refresh_token",
  });
}

/** An app-only token for `scope`. Never persisted here: it is the tenant's key to every consented mailbox. */
export function clientCredentialsToken(client: OAuthClient, scope: string): Promise<TokenSet> {
  return tokenRequest(client, "app", {
    client_id: client.clientId,
    client_secret: client.clientSecret,
    scope,
    grant_type: "client_credentials",
  });
}

export const GOOGLE_REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";

/**
 * Revokes the refresh token and the access tokens made from it. True also for a grant Google no longer knew (400
 * `invalid_token`); false when Google could not be asked, which the caller notes and never waits on. Never
 * retried.
 */
export async function revokeGoogleGrant(token: string, opts: { fetch?: typeof fetch; timeoutMs?: number } = {}): Promise<boolean> {
  const doFetch = opts.fetch ?? ((url, init) => fetch(url, init));
  try {
    const res = await doFetch(GOOGLE_REVOKE_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
    });
    if (res.ok) return true;
    const text = await res.text();
    return res.status === 400 && /invalid_token/.test(text);
  } catch {
    return false;
  }
}

/** The shape a product's own table is read as. */
export interface StoredConnection {
  accessToken?: string | null;
  tokenExpiry?: string | null;
  refreshToken: string;
  /** The provider already refused this grant. Asking again only adds noise until the person reconnects. */
  needsReconnect: boolean;
}

export interface OAuthTokenStore {
  /** Persist a refresh. `refreshToken` is set only when the provider rotated it: leave the stored one alone otherwise. */
  saveRefreshed(tokens: { accessToken: string; tokenExpiry: string; refreshToken?: string }): Promise<void>;
  /** Record that the grant is dead. Called once per death: later calls short-circuit on `needsReconnect`. */
  markNeedsReconnect(): Promise<void>;
}

/** The stored grant was refused for good; only a fresh consent brings it back. Carries no provider body, so it is safe to log. */
export class OAuthNeedsReconnectError extends Error {
  constructor() {
    super("connection needs to be reconnected");
    this.name = "OAuthNeedsReconnectError";
  }
}

/**
 * The stored token while it has more than `skewMs` left, else a refresh persisted through the store. A dead grant
 * marks the connection and throws `OAuthNeedsReconnectError`; anything transient is rethrown, so an outage never
 * demotes a working connection.
 * Entra rotates the refresh token: dropping the new one would let every Microsoft connection die at the original
 * token's inactivity window.
 */
export async function freshAccessToken(
  refresh: (refreshToken: string) => Promise<Pick<TokenSet, "accessToken" | "tokenExpiry" | "refreshToken">>,
  conn: StoredConnection,
  store: OAuthTokenStore,
  skewMs = 60_000,
): Promise<string> {
  if (conn.accessToken && conn.tokenExpiry && new Date(conn.tokenExpiry).getTime() - Date.now() > skewMs) return conn.accessToken;
  if (conn.needsReconnect) throw new OAuthNeedsReconnectError();
  let tokens: Awaited<ReturnType<typeof refresh>>;
  try {
    tokens = await refresh(conn.refreshToken);
  } catch (err) {
    if (!grantIsDead(err)) throw err;
    await store.markNeedsReconnect();
    throw new OAuthNeedsReconnectError();
  }
  await store.saveRefreshed({ accessToken: tokens.accessToken, tokenExpiry: tokens.tokenExpiry, refreshToken: tokens.refreshToken });
  return tokens.accessToken;
}
