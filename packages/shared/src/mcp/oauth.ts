/**
 * The OAuth 2.1 authorization server every suite MCP server runs for itself —
 * authorization code + PKCE S256, public clients, and two ways for a client to
 * say who it is:
 *
 * - **Dynamic Client Registration** (RFC 7591): the client POSTs its metadata
 *   and gets an opaque `mcpc_…` id stored in the product's `oauth_clients`.
 * - **Client ID Metadata Document** (CIMD, the MCP spec's successor to DCR):
 *   the client_id IS an https URL, and we fetch the document it names. This is
 *   what claude.ai's "Add custom connector" dialog uses by default ("Use
 *   Claude's published identity"), and what Claude Code sends.
 *
 * Corsac and Fennec carried this logic verbatim (175 lines each) and had
 * already drifted on redemption; Pampas, Admin and Pulse gained it with this
 * file. The tables stay in each product and arrive as an `OAuthStore` port —
 * this package holds ports, never tables (see ../../AGENTS.md). Pulse's API
 * reaches it through its committed `apps/api/packages/shared` symlink, and
 * passes its own token and code-hash functions (`newToken`, `hashCode` below).
 *
 * The issued access token is not decided here either: each product mints its
 * own long-lived per-user API key at the token endpoint, so an OAuth
 * connection authenticates and is revoked exactly like a pasted key.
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
 * The `grant_type` of an unattended sign-in (RFC 6749 §4.4). It is offered
 * only to a confidential client a product has bound to a non-human principal
 * (Admin: an agent identity); this module authenticates the client and the
 * product decides who it stands for. A person's client never reaches it.
 */
export const CLIENT_CREDENTIALS_GRANT = "client_credentials";

/** OAuth error with a machine code (RFC 6749 §5.2 / §4.1.2.1) for the response. */
export class OAuthError extends Error {
  constructor(
    public readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "OAuthError";
  }
}

/** PKCE S256 transform: base64url(SHA256(code_verifier)). */
export function pkceS256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/**
 * The client credentials a token request carries: HTTP Basic
 * (client_secret_basic, both halves form-urlencoded per RFC 6749 §2.3.1) or
 * form fields (client_secret_post). Both at once is refused (§2.3).
 */
export function readTokenClientCredentials(
  authorization: string | null | undefined,
  form: { clientId?: string; clientSecret?: string },
): { clientId: string; clientSecret: string | undefined } {
  const basic = /^Basic\s+(.+)$/i.exec(authorization ?? "");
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
 * The `/oauth/authorize` path that reproduces this exact request — used to
 * bounce an unauthenticated user through sign-in and back. One builder so the
 * callers can never drift on which params survive the round trip.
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
 * True when a client_id is a CIMD URL: any https URL with a path (
 * "every client"; it was claude.ai and claude.com only, so VS Code, whose
 * document lives at vscode.dev, was told it was not registered).
 *
 * A document is self-asserted, so trusting its origin was never what kept a
 * code safe: every redirect URI it names must pass `isAllowedMcpRedirectUri`,
 * and the consent screen names the host that serves the document. What an
 * open list does decide is what the server fetches, so the fetch goes through
 * the suite's SSRF guard (`fetchCimdDocument`): public addresses only, the
 * vetted address dialled, no redirect followed.
 */
export function isCimdClientId(clientId: string): boolean {
  let u: URL;
  try {
    u = new URL(clientId);
  } catch {
    return false;
  }
  // The draft requires https, a path, and no fragment; we also refuse
  // credentials and a query so the stored id is the one canonical spelling.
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
 * GET a client metadata document through the outbound guard: the host must
 * resolve only to public addresses, the socket dials the vetted one, a
 * redirect is refused rather than followed, and at most 16 KB is read.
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
   * sha256 of the client secret, for a client an operator created by hand as
   * confidential (claude.ai's "Use your own OAuth client" with a secret).
   * Absent or null: a public client, authenticated by PKCE alone. A store
   * without the column simply never returns it.
   */
  secretHash?: string | null;
}

/**
 * Fetch and validate a client metadata document. The document's own client_id
 * must equal the URL it was fetched from, and every redirect URI it declares
 * must be one we would accept from DCR. Throws OAuthError("invalid_client").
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

/**
 * The name a consent screen shows. For a CIMD client the document is
 * self-asserted, so the spec says to name the host that serves it.
 */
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
 * OAuth 2.0 Authorization Server Metadata (RFC 8414). Claude uses CIMD only
 * when BOTH `client_id_metadata_document_supported` and "none" in
 * `token_endpoint_auth_methods_supported` are present; otherwise it falls back
 * to the registration endpoint.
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
    // "none" is what Claude's CIMD and DCR clients use and must stay listed;
    // the two secret methods serve a client created by hand as confidential.
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    client_id_metadata_document_supported: true,
  };
}

/**
 * OAuth 2.0 Protected Resource Metadata (RFC 9728). `resource` must equal the
 * MCP URL exactly as a person pastes it; Claude uses only the first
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
 * The `Response` a `/.well-known/oauth-protected-resource` route returns: the
 * document above, JSON-encoded, with the fields a product adds on top and the
 * cache header it ships. One call where nine routes each wrapped
 * `protectedResourceMetadata` in `Response.json`/`NextResponse.json` — or, in
 * Arctic's case, hand-rolled the body outright.
 *
 * Framework-free (no Request needed: every route but Arctic's answers from its
 * configured origin, and Arctic passes the issuer it derives). `cacheControl`
 * is opt-in because the suite deliberately ships more than one regime — an
 * hour for the static documents Culpeo, Pampas and Library serve, five
 * minutes on Admin, none on the others — so centralizing must not quietly
 * change what any deployment sends.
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
    /** The `cache-control` value to send; omit for none, as before. */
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
  /**
   * The scope the person consented to, when the store reads it back. Optional
   * so a store that never selects it still satisfies the port; `consumeAuthCode`
   * passes it on only when the store supplied it. Pulse mints a `read` or
   * `write` key from it.
   */
  scope?: string | null;
}

/**
 * What a product's tables must do. `upsertClient` exists for CIMD: the fetched
 * document is written to `oauth_clients` so the auth code's foreign key holds,
 * and so a transient fetch failure can fall back to the last good copy.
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
   * Create a client by hand — what an operator does in the product's settings
   * so a person can pick claude.ai's "Use your own OAuth client". Same
   * redirect rule as DCR. A confidential client gets a secret, returned ONCE
   * and stored only as its sha256.
   */
  async function createManualClient(input: {
    clientName: string;
    redirectUris: string[];
    confidential: boolean;
    /**
     * Origins the operator trusts to receive a code at an exact https URI (a
     * server-side relying party such as pmc). Honoured only with
     * `confidential: true`, so a stolen code is useless without the secret.
     * Default none: the DCR redirect rule.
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
   * The token endpoint's client check (RFC 6749 §2.3). A confidential client
   * must present its secret; a public one (CIMD, DCR, hand-made without a
   * secret) is identified by client_id and proven by PKCE. Throws
   * OAuthError("invalid_client"), which the route answers with 401.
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
   * Create a client for a machine: confidential, no redirect URIs (so the
   * authorization-code flow can never complete with it), and a secret returned
   * ONCE and stored only as its sha256. What the client stands for is the
   * product's to record; nothing here binds it to anybody.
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
   * The client check of a `client_credentials` request. Stricter than
   * {@link authenticateClient}: the client must be confidential and must prove
   * it, because for this grant the secret is the whole credential. A public
   * client (CIMD, DCR, hand-made without a secret) is `unauthorized_client`,
   * never admitted on its id alone. An unknown id or a wrong secret is
   * `invalid_client`. Whether the client may be an agent is the caller's check.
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
   * Look a client up by id. A CIMD id is fetched (at most once an hour per
   * process) and written through to the store; if the fetch fails, the last
   * stored copy is used, so a blip at the client's host does not break a token
   * exchange that is already under way.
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

  /**
   * Mint an authorization code bound to (client, user, redirect_uri, PKCE
   * challenge). Returns the RAW code — only its hash (`hashCode`) is stored.
   */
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
   * Exchange a code for the user it belongs to, enforcing the whole grant:
   * the code exists, matches the client and redirect_uri, is unexpired, passes
   * PKCE, and is unused. Single-use is the store's atomic claim, so a replayed
   * code (or a race) fails with invalid_grant. `scope` is present only when
   * the store read it back with the code, so a store that does not select it
   * gets exactly `{ userId }`, as before.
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
