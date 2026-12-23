/**
 * The OAuth 2.1 authorization server: authorization code + PKCE S256, public clients. A client is known by Dynamic
 * Client Registration (RFC 7591), or by a Client ID Metadata Document, whose client_id IS the https URL of its
 * document; claude.ai and Claude Code use that. The tables arrive as an `OAuthStore` port, and the product decides
 * what the access token is.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { newToken, sha256Hex } from "../auth/tokens.ts";
import { safeEqual } from "../crypto/purpose-keys.ts";
import {
  isAllowedMcpRedirectUri,
  isTrustedRelyingPartyRedirectUri,
  matchesMcpGrantRedirectUri,
  redirectDisplayTarget,
} from "./redirect-uri.ts";
import { type LookupFn, pinnedGet, resolveOutboundAddresses } from "../net/outbound.ts";

/** Authorization codes are single-use and short-lived. */
export const AUTH_CODE_TTL_MS = 5 * 60_000;

/**
 * RFC 6749 §4.4. Only for a confidential client bound to a non-human principal: this module authenticates the
 * client, and the product decides who it stands for. A person's client never reaches it.
 */
export const CLIENT_CREDENTIALS_GRANT = "client_credentials";

/** OAuth error with a machine code (RFC 6749 §5.2 / §4.1.2.1) for the response. */
export class OAuthError extends Error {
  public readonly code: string;
  constructor(
    code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.code = code;
    this.name = "OAuthError";
  }
}

/** PKCE S256 transform: base64url(SHA256(code_verifier)). */
export function pkceS256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** HTTP Basic (both halves form-urlencoded, RFC 6749 §2.3.1) or form fields. Both at once is refused. */
export function readTokenClientCredentials(
  authorization: string | null | undefined,
  form: { clientId?: string; clientSecret?: string },
): { clientId: string; clientSecret: string | undefined } {
  const basic = /^Basic\s(.+)$/i.exec(authorization ?? "");
  if (basic) {
    if (form.clientSecret) {
      throw new OAuthError("invalid_request", "use one client authentication method");
    }
    let decoded: string;
    try {
      decoded = Buffer.from(basic[1]!.trim(), "base64").toString("utf8");
    } catch {
      throw new OAuthError("invalid_client", "malformed Basic credentials");
    }
    const i = decoded.indexOf(":");
    if (i < 0) throw new OAuthError("invalid_client", "malformed Basic credentials");
    const decode = (v: string) => {
      try {
        return decodeURIComponent(v.replace(/\+/g, " "));
      } catch {
        throw new OAuthError("invalid_client", "malformed Basic credentials");
      }
    };
    const clientId = decode(decoded.slice(0, i));
    if (form.clientId && form.clientId !== clientId) {
      throw new OAuthError("invalid_request", "client_id does not match the Basic credentials");
    }
    return { clientId, clientSecret: decode(decoded.slice(i + 1)) };
  }
  return { clientId: form.clientId ?? "", clientSecret: form.clientSecret || undefined };
}

/** Constant-time check of a code_verifier against the stored S256 challenge. */
export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!verifier) return false;
  const a = Buffer.from(pkceS256(verifier));
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Bounces an unauthenticated user through sign-in and back. One builder, so callers cannot drift on which params
 * survive.
 */
export function authorizePath(p: {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scope?: string;
  state?: string;
}): string {
  const qs = new URLSearchParams({
    response_type: "code",
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    code_challenge: p.codeChallenge,
    code_challenge_method: "S256",
  });
  if (p.scope) qs.set("scope", p.scope);
  if (p.state) qs.set("state", p.state);
  return `/oauth/authorize?${qs.toString()}`;
}

const CIMD_TIMEOUT_MS = 5_000;
const CIMD_MAX_BYTES = 16 * 1024;
/** How long a fetched document is trusted in-process before it is fetched again. */
export const CIMD_CACHE_MS = 60 * 60_000;

/**
 * Any https URL with a path. A document is self-asserted, so its origin is never trusted: every redirect URI must
 * pass `isAllowedMcpRedirectUri`, and the consent screen names the host. The fetch goes through the SSRF guard
 * (`fetchCimdDocument`).
 */
export function isCimdClientId(clientId: string): boolean {
  let u: URL;
  try {
    u = new URL(clientId);
  } catch {
    return false;
  }
  // We also refuse credentials and a query, so the stored id is the one canonical spelling.
  return (
    u.protocol === "https:" &&
    u.pathname.length > 1 &&
    !u.search &&
    !u.hash &&
    !u.username &&
    !u.password &&
    u.href === clientId
  );
}

/**
 * The host must resolve only to public addresses, the socket dials the vetted one, a redirect is refused, and at
 * most 16 KB is read.
 */
async function fetchCimdDocument(url: string, lookup?: LookupFn): Promise<string> {
  const subject = "client metadata";
  const addrs = await resolveOutboundAddresses(url, {
    subject,
    requireHttps: true,
    refuseNonPublicHostnames: true,
    blockMulticast: true,
    lookup,
  });
  const address = addrs[0]?.address;
  if (!address) throw new Error("host did not resolve");
  const res = await pinnedGet({
    url: new URL(url),
    address,
    headers: { accept: "application/json" },
    timeoutMs: CIMD_TIMEOUT_MS,
    timeoutLabel: subject,
    maxBytes: CIMD_MAX_BYTES + 1,
    refuseRedirects: () => new Error("redirected"),
  });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  return res.body.toString("utf8");
}

export interface RegisteredClient {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  /**
   * sha256 of the client secret, for a client an operator made by hand as confidential. Absent or null: a public
   * client, authenticated by PKCE alone.
   */
  secretHash?: string | null;
}

/**
 * The document's client_id must equal the URL it was fetched from, and every redirect URI must be one DCR would
 * accept. Throws OAuthError("invalid_client").
 */
export async function fetchCimdClient(
  clientId: string,
  fetchImpl?: typeof fetch,
  lookup?: LookupFn,
): Promise<RegisteredClient> {
  if (!isCimdClientId(clientId)) throw new OAuthError("invalid_client", "client_id is not a metadata URL");
  let doc: unknown;
  try {
    let text: string;
    if (fetchImpl) {
      // A caller's own fetch (tests): the guard is theirs.
      const res = await fetchImpl(clientId, {
        headers: { accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(CIMD_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      text = await res.text();
    } else {
      text = await fetchCimdDocument(clientId, lookup);
    }
    if (text.length > CIMD_MAX_BYTES) throw new Error("document too large");
    doc = JSON.parse(text);
  } catch (e) {
    throw new OAuthError(
      "invalid_client",
      `could not read client metadata: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  const d = (doc ?? {}) as { client_id?: unknown; client_name?: unknown; redirect_uris?: unknown };
  if (d.client_id !== clientId) {
    throw new OAuthError("invalid_client", "client metadata client_id does not match its URL");
  }
  const uris = Array.isArray(d.redirect_uris)
    ? d.redirect_uris.filter((u): u is string => typeof u === "string")
    : [];
  if (uris.length === 0 || !uris.every(isAllowedMcpRedirectUri)) {
    throw new OAuthError("invalid_client", "client metadata names a redirect_uri we do not accept");
  }
  const name = typeof d.client_name === "string" && d.client_name.trim() ? d.client_name.trim() : "";
  return {
    clientId,
    clientName: (name || new URL(clientId).host).slice(0, 200),
    redirectUris: uris,
  };
}

/** A CIMD document is self-asserted, so a consent screen must name the host that serves it. */
export function clientDisplayName(client: RegisteredClient): string {
  if (!isCimdClientId(client.clientId)) {
    // A dynamically registered client chose its own name: never show it alone.
    if (!client.clientId.startsWith("mcpc_") || client.secretHash) return client.clientName;
    const first = client.redirectUris[0];
    return first
      ? `${client.clientName} (unverified, ${redirectDisplayTarget(first)})`
      : `${client.clientName} (unverified)`;
  }
  const host = new URL(client.clientId).host;
  return client.clientName === host ? host : `${client.clientName} (${host})`;
}

/**
 * RFC 8414. Claude uses CIMD only when BOTH `client_id_metadata_document_supported` and "none" in
 * `token_endpoint_auth_methods_supported` are present; otherwise it falls back to registration.
 */
export function authorizationServerMetadata(
  issuer: string,
  opts: {
    authorizePath?: string;
    tokenPath?: string;
    registerPath?: string;
    scopes?: readonly string[];
    refreshTokens?: boolean;
    /** Advertise the `client_credentials` grant (Admin's agent clients). */
    clientCredentials?: boolean;
  } = {},
): Record<string, unknown> {
  const grants = ["authorization_code"];
  if (opts.refreshTokens) grants.push("refresh_token");
  if (opts.clientCredentials) grants.push(CLIENT_CREDENTIALS_GRANT);
  return {
    issuer,
    authorization_endpoint: `${issuer}${opts.authorizePath ?? "/oauth/authorize"}`,
    token_endpoint: `${issuer}${opts.tokenPath ?? "/api/oauth/token"}`,
    registration_endpoint: `${issuer}${opts.registerPath ?? "/api/oauth/register"}`,
    ...(opts.scopes ? { scopes_supported: [...opts.scopes] } : {}),
    response_types_supported: ["code"],
    grant_types_supported: grants,
    code_challenge_methods_supported: ["S256"],
    // "none" is what Claude's CIMD and DCR clients use and must stay listed; the secret methods serve a hand-made
    // confidential client.
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    client_id_metadata_document_supported: true,
  };
}

/**
 * RFC 9728. `resource` must equal the MCP URL exactly as a person pastes it; Claude uses only the first
 * authorization server.
 */
export function protectedResourceMetadata(
  origin: string,
  mcpPath: string,
  opts: { issuer?: string; scopes?: readonly string[] } = {},
): Record<string, unknown> {
  return {
    resource: `${origin}${mcpPath}`,
    authorization_servers: [opts.issuer ?? origin],
    bearer_methods_supported: ["header"],
    ...(opts.scopes ? { scopes_supported: [...opts.scopes] } : {}),
  };
}

/** The `WWW-Authenticate` value an MCP endpoint's 401 carries (RFC 9728 §5.1). */
export function mcpBearerChallenge(resourceMetadataUrl: string, realm?: string): string {
  return `Bearer ${realm ? `realm="${realm}", ` : ""}resource_metadata="${resourceMetadataUrl}"`;
}

/**
 * What a `/.well-known/oauth-protected-resource` route returns. `cacheControl` is opt-in: products deliberately
 * send different ones.
 */
export function protectedResourceResponse(
  origin: string,
  mcpPath: string,
  opts: {
    issuer?: string;
    scopes?: readonly string[];
    /** `resource_name`, the human label a consent screen can show. */
    resourceName?: string;
    /** `resource_documentation`, typically the product's API docs URL. */
    resourceDocumentation?: string;
    /** Omit for none. */
    cacheControl?: string;
  } = {},
): Response {
  const metadata = protectedResourceMetadata(origin, mcpPath, {
    issuer: opts.issuer,
    scopes: opts.scopes,
  });
  if (opts.resourceName) metadata.resource_name = opts.resourceName;
  if (opts.resourceDocumentation) metadata.resource_documentation = opts.resourceDocumentation;
  return Response.json(metadata, {
    headers: opts.cacheControl ? { "cache-control": opts.cacheControl } : {},
  });
}

export interface StoredAuthCode {
  id: string;
  clientId: string;
  userId: string;
  redirectUri: string;
  codeChallenge: string;
  expiresAt: Date;
  /** The scope the person consented to, when the store reads it back. */
  scope?: string | null;
}

/**
 * `upsertClient` is for CIMD: the fetched document is stored so the auth code's foreign key holds, and so a failed
 * fetch can fall back to the last good copy.
 */
export interface OAuthStore {
  insertClient(c: RegisteredClient): Promise<void>;
  upsertClient(c: RegisteredClient): Promise<void>;
  findClient(clientId: string): Promise<RegisteredClient | null>;
  insertCode(row: StoredAuthCode & { codeHash: string; scope: string | null }): Promise<void>;
  findCodeByHash(codeHash: string): Promise<StoredAuthCode | null>;
  /** Atomically mark the code consumed; false when someone already did. */
  claimCode(id: string): Promise<boolean>;
}

export interface OAuthServiceDeps {
  newId: () => string;
  fetch?: typeof fetch;
  now?: () => number;
  /** The random part of a client id (`mcpc_…`) and an auth code (`mcpac_…`). Default `newToken`. */
  newToken?: () => string;
  /** How an auth code is hashed for storage and lookup. Default `sha256Hex`. */
  hashCode?: (code: string) => string;
}

export function createOAuthService(store: OAuthStore, deps: OAuthServiceDeps) {
  const now = deps.now ?? Date.now;
  const token = deps.newToken ?? newToken;
  const hashCode = deps.hashCode ?? sha256Hex;
  const fetchedAt = new Map<string, number>();

  function validateNewClient(
    input: {
      clientName?: string;
      redirectUris: string[];
    },
    trustedOrigins: readonly string[] = [],
  ): RegisteredClient {
    const uris = (input.redirectUris ?? []).filter((u): u is string => typeof u === "string");
    if (uris.length === 0) {
      throw new OAuthError("invalid_redirect_uri", "at least one redirect_uri is required");
    }
    for (const u of uris) {
      if (!isAllowedMcpRedirectUri(u) && !isTrustedRelyingPartyRedirectUri(u, trustedOrigins)) {
        throw new OAuthError("invalid_redirect_uri", `redirect_uri not allowed: ${u}`);
      }
    }
    return {
      clientId: `mcpc_${token()}`,
      clientName: (input.clientName?.trim() || "MCP client").slice(0, 200),
      redirectUris: uris,
    };
  }

  /** Register a public client (DCR). No secret is issued. */
  async function registerClient(input: {
    clientName?: string;
    redirectUris: string[];
  }): Promise<RegisteredClient> {
    const c = validateNewClient(input);
    await store.insertClient(c);
    return c;
  }

  /**
   * For claude.ai's "Use your own OAuth client". Same redirect rule as DCR. A confidential client's secret is
   * returned ONCE and stored only as its sha256.
   */
  async function createManualClient(input: {
    clientName: string;
    redirectUris: string[];
    confidential: boolean;
    /**
     * Origins the operator trusts to receive a code at an exact https URI. Honoured only with `confidential: true`, so
     * a stolen code is useless without the secret. Default none.
     */
    trustedRedirectOrigins?: readonly string[];
  }): Promise<{ client: RegisteredClient; clientSecret: string | null }> {
    const pub = validateNewClient(
      input,
      input.confidential ? (input.trustedRedirectOrigins ?? []) : [],
    );
    const clientSecret = input.confidential ? `mcps_${token()}` : null;
    const client: RegisteredClient = {
      ...pub,
      secretHash: clientSecret ? sha256Hex(clientSecret) : null,
    };
    await store.insertClient(client);
    return { client, clientSecret };
  }

  /**
   * RFC 6749 §2.3. A confidential client must present its secret; a public one is identified by client_id and proven
   * by PKCE. Throws OAuthError("invalid_client"), a 401.
   */
  async function authenticateClient(
    clientId: string,
    clientSecret: string | undefined,
  ): Promise<RegisteredClient> {
    const client = await getClient(clientId);
    if (!client) throw new OAuthError("invalid_client", "unknown client_id");
    if (client.secretHash) {
      if (!clientSecret || !safeEqual(sha256Hex(clientSecret), client.secretHash)) {
        throw new OAuthError("invalid_client", "client authentication failed");
      }
    }
    return client;
  }

  /**
   * A machine's client: confidential, no redirect URIs (so the authorization-code flow can never complete with it),
   * and a secret returned ONCE. Nothing here binds it to anybody: the product records that.
   */
  async function createMachineClient(input: {
    clientName: string;
  }): Promise<{ client: RegisteredClient; clientSecret: string }> {
    const clientSecret = `mcps_${token()}`;
    const client: RegisteredClient = {
      clientId: `mcpc_${token()}`,
      clientName: (input.clientName.trim() || "Machine client").slice(0, 200),
      redirectUris: [],
      secretHash: sha256Hex(clientSecret),
    };
    await store.insertClient(client);
    return { client, clientSecret };
  }

  /**
   * For `client_credentials` the secret is the whole credential, so a public client is `unauthorized_client`, never
   * admitted on its id alone. An unknown id or wrong secret is `invalid_client`. Whether the client may be an agent
   * is the caller's check.
   */
  async function authenticateConfidentialClient(
    clientId: string,
    clientSecret: string | undefined,
  ): Promise<RegisteredClient> {
    if (!clientId || isCimdClientId(clientId)) {
      throw new OAuthError("unauthorized_client", "this client cannot use the client_credentials grant");
    }
    const client = await store.findClient(clientId);
    if (!client) throw new OAuthError("invalid_client", "client authentication failed");
    if (!client.secretHash) {
      throw new OAuthError("unauthorized_client", "this client cannot use the client_credentials grant");
    }
    if (!clientSecret || !safeEqual(sha256Hex(clientSecret), client.secretHash)) {
      throw new OAuthError("invalid_client", "client authentication failed");
    }
    return client;
  }

  /**
   * A CIMD id is fetched at most once an hour per process and written through to the store. If the fetch fails the
   * last stored copy is used, so a blip at the client's host does not break an exchange under way.
   */
  async function getClient(clientId: string): Promise<RegisteredClient | null> {
    if (!clientId) return null;
    if (!isCimdClientId(clientId)) return store.findClient(clientId);
    const last = fetchedAt.get(clientId);
    if (last !== undefined && now() - last < CIMD_CACHE_MS) return store.findClient(clientId);
    try {
      const c = await fetchCimdClient(clientId, deps.fetch);
      await store.upsertClient(c);
      fetchedAt.set(clientId, now());
      return c;
    } catch (e) {
      const stored = await store.findClient(clientId);
      if (stored) return stored;
      if (e instanceof OAuthError) return null;
      throw e;
    }
  }

  /** Bound to (client, user, redirect_uri, PKCE challenge). Returns the RAW code; only its hash is stored. */
  async function issueAuthCode(input: {
    clientId: string;
    userId: string;
    redirectUri: string;
    codeChallenge: string;
    scope?: string;
  }): Promise<string> {
    const code = `mcpac_${token()}`;
    await store.insertCode({
      id: deps.newId(),
      codeHash: hashCode(code),
      clientId: input.clientId,
      userId: input.userId,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      scope: input.scope ?? null,
      expiresAt: new Date(now() + AUTH_CODE_TTL_MS),
    });
    return code;
  }

  /**
   * Enforces the whole grant: the code matches the client and redirect_uri, is unexpired, passes PKCE and is unused.
   * Single use is the store's atomic claim, so a replay or a race fails with invalid_grant.
   */
  async function consumeAuthCode(input: {
    code: string;
    clientId: string;
    redirectUri: string;
    codeVerifier: string;
  }): Promise<{ userId: string; scope?: string | null }> {
    const row = await store.findCodeByHash(hashCode(input.code));
    if (!row) throw new OAuthError("invalid_grant", "unknown or expired code");
    if (row.clientId !== input.clientId) throw new OAuthError("invalid_grant", "client mismatch");
    if (!matchesMcpGrantRedirectUri(row.redirectUri, input.redirectUri)) {
      throw new OAuthError("invalid_grant", "redirect_uri mismatch");
    }
    if (row.expiresAt.getTime() < now()) throw new OAuthError("invalid_grant", "code expired");
    if (!pkceMatches(input.codeVerifier, row.codeChallenge)) {
      throw new OAuthError("invalid_grant", "PKCE verification failed");
    }
    if (!(await store.claimCode(row.id))) throw new OAuthError("invalid_grant", "code already used");
    return row.scope === undefined ? { userId: row.userId } : { userId: row.userId, scope: row.scope };
  }

  return {
    registerClient,
    createManualClient,
    createMachineClient,
    authenticateClient,
    authenticateConfidentialClient,
    getClient,
    issueAuthCode,
    consumeAuthCode,
  };
}

export type OAuthService = ReturnType<typeof createOAuthService>;
