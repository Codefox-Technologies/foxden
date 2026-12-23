/**
 * The HTTP layer around `./oauth.ts`. A product hands each factory its service, what the access token is (`mint`),
 * who may register at what rate (`allow`) and the issuer. No framework import. The bodies, statuses and headers
 * are the contract with every client already connected.
 */
import { boundedJson } from "../http/body.ts";
import {
  CLIENT_CREDENTIALS_GRANT,
  OAuthError,
  authorizationServerMetadata,
  readTokenClientCredentials,
  type OAuthService,
  type RegisteredClient,
} from "./oauth.ts";
import { readAuthzParams, validateAuthzRequest, type AuthzParams } from "./authorize-request.ts";
import { isUnfamiliarMcpRedirectUri, redirectDisplayTarget } from "./redirect-uri.ts";

/** A client registers once per install, so ten in ten minutes is generous. The counter lives in the product. */
export const REGISTER_RATE_LIMIT = { max: 10, windowMs: 10 * 60_000 } as const;

/** Largest registration body read: a client's metadata is a few hundred bytes. */
const REGISTER_BODY_LIMIT = 16384;

const NO_STORE = { "cache-control": "no-store" } as const;

/** RFC 6749 §5.2. A failed client authentication is a 401 carrying the scheme the client may retry with. */
function oauthErrorResponse(
  realm: string,
  code: string,
  description?: string,
  status = 400,
): Response {
  const invalidClient = code === "invalid_client";
  return Response.json(
    { error: code, ...(description ? { error_description: description } : {}) },
    {
      status: invalidClient ? 401 : status,
      headers: {
        ...NO_STORE,
        ...(invalidClient ? { "www-authenticate": `Basic realm="${realm}"` } : {}),
      },
    },
  );
}

/** The two service calls the authorization_code leg makes. */
interface TokenOAuth {
  authenticateClient(clientId: string, clientSecret: string | undefined): Promise<RegisteredClient>;
  consumeAuthCode(input: {
    code: string;
    clientId: string;
    redirectUri: string;
    codeVerifier: string;
  }): Promise<{ userId: string; scope?: string | null }>;
}

interface MintedToken {
  accessToken: string;
  /** The `scope` the response reports. */
  scope: string;
  /** Seconds, for a token that expires. Omitted for a long-lived key. */
  expiresIn?: number;
}

export interface TokenRouteOptions {
  /** The `realm` of the Basic challenge a failed client authentication carries. */
  realm: string;
  /** Resolved per request, so a product can build its service lazily. */
  oauth: () => TokenOAuth;
  /**
   * Runs after the code is spent, so a refusal here is a thrown `OAuthError("invalid_grant", ...)` and the code
   * cannot be retried into a key. `scope` is what the store read back with the code.
   */
  mint(ctx: {
    client: RegisteredClient;
    userId: string;
    scope: string | null | undefined;
    code: string;
  }): Promise<MintedToken>;
  /**
   * The unattended grant (RFC 6749 §4.4), only for a product that binds a confidential client to a non-human
   * principal. Without it the grant is unsupported.
   */
  clientCredentials?: {
    oauth: () => Pick<OAuthService, "authenticateConfidentialClient">;
    mint(ctx: { client: RegisteredClient }): Promise<MintedToken>;
  };
  /** True while the product's MCP surface is switched off: every call is a 503. */
  disabled?: () => boolean;
}

function tokenBody(t: MintedToken): Record<string, unknown> {
  return {
    access_token: t.accessToken,
    token_type: "Bearer",
    ...(t.expiresIn !== undefined ? { expires_in: t.expiresIn } : {}),
    scope: t.scope,
  };
}

const TOKEN_HEADERS = { ...NO_STORE, pragma: "no-cache" } as const;

/**
 * The authorization_code grant with PKCE, and optionally client_credentials. The order is the security posture:
 * the client is authenticated BEFORE the code is touched, so a confidential client with a wrong secret cannot
 * spend a code. Anything unexpected is logged and answered as `server_error`.
 */
export function createTokenRoute(opts: TokenRouteOptions): (req: Request) => Promise<Response> {
  const fail = (code: string, description?: string, status = 400) =>
    oauthErrorResponse(opts.realm, code, description, status);

  async function authorizationCode(req: Request, form: FormData): Promise<Response> {
    const code = String(form.get("code") ?? "");
    const redirectUri = String(form.get("redirect_uri") ?? "");
    const codeVerifier = String(form.get("code_verifier") ?? "");
    try {
      const { clientId, clientSecret } = readTokenClientCredentials(req.headers.get("authorization"), {
        clientId: String(form.get("client_id") ?? "") || undefined,
        clientSecret: String(form.get("client_secret") ?? "") || undefined,
      });
      if (!code || !clientId || !redirectUri || !codeVerifier) {
        return fail("invalid_request", "code, client_id, redirect_uri and code_verifier are required");
      }
      const oauth = opts.oauth();
      // A confidential client with a missing or wrong secret must not spend the code. A public client passes on its id
      // alone.
      const client = await oauth.authenticateClient(clientId, clientSecret);
      const { userId, scope } = await oauth.consumeAuthCode({ code, clientId, redirectUri, codeVerifier });
      const minted = await opts.mint({ client, userId, scope, code });
      return Response.json(tokenBody(minted), { status: 200, headers: TOKEN_HEADERS });
    } catch (e) {
      if (e instanceof OAuthError) return fail(e.code, e.message);
      console.error("[oauth] token exchange failed:", e);
      return fail("server_error", undefined, 500);
    }
  }

  async function clientCredentials(
    req: Request,
    form: FormData,
    cc: NonNullable<TokenRouteOptions["clientCredentials"]>,
  ): Promise<Response> {
    try {
      const { clientId, clientSecret } = readTokenClientCredentials(req.headers.get("authorization"), {
        clientId: String(form.get("client_id") ?? "") || undefined,
        clientSecret: String(form.get("client_secret") ?? "") || undefined,
      });
      if (!clientId) return fail("invalid_client", "client authentication failed");
      // The secret first: a caller who cannot prove it learns nothing about what a client is bound to.
      const client = await cc.oauth().authenticateConfidentialClient(clientId, clientSecret);
      const minted = await cc.mint({ client });
      return Response.json(tokenBody(minted), { status: 200, headers: TOKEN_HEADERS });
    } catch (e) {
      if (e instanceof OAuthError) return fail(e.code, e.message);
      console.error("[oauth] client_credentials failed:", e);
      return fail("server_error", undefined, 500);
    }
  }

  return async (req) => {
    if (opts.disabled?.()) return fail("temporarily_unavailable", undefined, 503);

    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return fail("invalid_request", "expected application/x-www-form-urlencoded body");
    }

    const grantType = String(form.get("grant_type") ?? "");
    if (grantType === CLIENT_CREDENTIALS_GRANT && opts.clientCredentials) {
      return clientCredentials(req, form, opts.clientCredentials);
    }
    if (grantType !== "authorization_code") {
      return fail("unsupported_grant_type", `unsupported grant_type: ${grantType || "(none)"}`);
    }
    return authorizationCode(req, form);
  };
}

export interface RegisterRouteOptions {
  /** Resolved per request. */
  oauth: () => Pick<OAuthService, "registerClient">;
  /** False is a 429. The product owns the counter and its caller address; the limit is `REGISTER_RATE_LIMIT`. */
  allow: (req: Request) => boolean | Promise<boolean>;
  /** True while the product's MCP surface is switched off: a 503. */
  disabled?: () => boolean;
}

const jsonNoStore = (body: unknown, status: number): Response =>
  Response.json(body, { status, headers: NO_STORE });

/**
 * RFC 7591, anonymous. Safe because a registration grants nothing (a person still clicks Allow, and confirms an
 * unfamiliar host), issues no secret, and the redirect-URI rule refuses unsafe callbacks. It can still grow a
 * table, hence the limit.
 */
export function createRegisterRoute(opts: RegisterRouteOptions): (req: Request) => Promise<Response> {
  return async (req) => {
    if (opts.disabled?.()) return jsonNoStore({ error: "temporarily_unavailable" }, 503);
    if (!(await opts.allow(req))) {
      return jsonNoStore(
        { error: "temporarily_unavailable", error_description: "too many registrations" },
        429,
      );
    }

    let body: unknown;
    try {
      body = await boundedJson(req, REGISTER_BODY_LIMIT);
    } catch {
      return jsonNoStore({ error: "invalid_client_metadata", error_description: "body must be JSON" }, 400);
    }
    const b = (body ?? {}) as { redirect_uris?: unknown; client_name?: unknown };
    const redirectUris = Array.isArray(b.redirect_uris)
      ? (b.redirect_uris as unknown[]).filter((u): u is string => typeof u === "string")
      : [];
    const clientName = typeof b.client_name === "string" ? b.client_name : undefined;

    try {
      const c = await opts.oauth().registerClient({ clientName, redirectUris });
      return jsonNoStore(
        {
          client_id: c.clientId,
          client_name: c.clientName,
          redirect_uris: c.redirectUris,
          grant_types: ["authorization_code"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        },
        201,
      );
    } catch (e) {
      if (e instanceof OAuthError) return jsonNoStore({ error: e.code, error_description: e.message }, 400);
      console.error("[oauth] register failed:", e);
      return jsonNoStore({ error: "server_error" }, 500);
    }
  };
}

export interface MetadataRouteOptions {
  /**
   * No trailing slash. Never a request's Host header: that would hand a client an authorization server chosen by
   * whoever sent the request.
   */
  issuer: (req: Request) => string;
  scopes?: readonly string[];
  refreshTokens?: boolean;
  clientCredentials?: boolean;
  /** Omit for none. */
  cacheControl?: string;
}

/** `GET /.well-known/oauth-authorization-server` (RFC 8414). */
export function createAuthorizationServerMetadataRoute(opts: MetadataRouteOptions): (req: Request) => Response {
  return (req) =>
    Response.json(
      authorizationServerMetadata(opts.issuer(req), {
        scopes: opts.scopes,
        refreshTokens: opts.refreshTokens,
        clientCredentials: opts.clientCredentials,
      }),
      { headers: opts.cacheControl ? { "cache-control": opts.cacheControl } : {} },
    );
}

/** The `AuthzParams` a consent form's hidden fields carry. `response_type` and the method are fixed. */
export function readAuthorizeForm(form: FormData): AuthzParams {
  const field = (name: string): string => {
    const v = form.get(name);
    return typeof v === "string" ? v : "";
  };
  return readAuthzParams({
    response_type: "code",
    client_id: field("client_id"),
    redirect_uri: field("redirect_uri"),
    code_challenge: field("code_challenge"),
    code_challenge_method: "S256",
    scope: field("scope"),
    state: field("state"),
  });
}

/**
 * The client's registered `redirect_uri` with the outcome and `state` set, never duplicated. Call it only with a
 * URI `validateAuthzRequest` accepted, or a tampered form makes this an open redirector.
 */
export function authorizeCallbackUrl(
  redirectUri: string,
  params: Record<string, string>,
  state: string,
): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  if (state) u.searchParams.set("state", state);
  return u.href;
}

/** A consent form, re-validated from scratch: the page's own check is not a guard on a posted form. */
async function validateAuthorizeForm(
  oauth: Pick<OAuthService, "getClient">,
  form: FormData,
): Promise<{ params: AuthzParams; client: RegisteredClient | null; invalid: string | null }> {
  const params = readAuthorizeForm(form);
  const client = params.clientId ? await oauth.getClient(params.clientId) : null;
  return { params, client, invalid: validateAuthzRequest(params, client) };
}

/** The consent form field whose value is the host the person confirmed (`redirectDisplayTarget`). */
export const REDIRECT_CONFIRM_FIELD = "confirm_redirect";

export type AuthorizeOutcome =
  /** The form does not describe an acceptable request; `message` is the user-visible copy. */
  | { kind: "invalid"; message: string; params: AuthzParams }
  /** The product's gate said no; nothing was issued. */
  | { kind: "refused"; params: AuthzParams }
  /** Send the browser here: the client's callback, with `code` or `error=access_denied`. */
  | { kind: "redirect"; url: string };

/**
 * Validates the posted form, sends a refusal to the client's callback, and otherwise issues the code bound to
 * `userId`, the client, the redirect URI and the PKCE challenge. `gate` is asked only for an Allow. Who `userId`
 * is, and what an `invalid` or `refused` outcome shows, is the product's.
 */
export async function decideAuthorization(
  oauth: Pick<OAuthService, "getClient" | "issueAuthCode">,
  form: FormData,
  opts: {
    userId: string;
    /** The scope stored with the code. Default: the form's, or none when blank. */
    scope?: string;
    gate?: () => Promise<boolean>;
    /** Operator-trusted https origins (`MCP_TRUSTED_REDIRECT_ORIGINS`): familiar, no confirmation. */
    trustedOrigins?: readonly string[];
  },
): Promise<AuthorizeOutcome> {
  const { params, client, invalid } = await validateAuthorizeForm(oauth, form);
  if (invalid || !client) {
    return { kind: "invalid", message: invalid ?? "Unknown client_id.", params };
  }
  if (form.get("decision") !== "allow") {
    return { kind: "redirect", url: authorizeCallbackUrl(params.redirectUri, { error: "access_denied" }, params.state) };
  }
  // An unfamiliar callback needs the person's own confirmation, posted as its display target. A hand-posted form
  // without it gets no code.
  if (
    isUnfamiliarMcpRedirectUri(params.redirectUri, opts.trustedOrigins) &&
    form.get(REDIRECT_CONFIRM_FIELD) !== redirectDisplayTarget(params.redirectUri)
  ) {
    return {
      kind: "invalid",
      message: "Confirm that you started this connection from the site named on the page, then allow it.",
      params,
    };
  }
  if (opts.gate && !(await opts.gate())) return { kind: "refused", params };
  const code = await oauth.issueAuthCode({
    clientId: client.clientId,
    userId: opts.userId,
    redirectUri: params.redirectUri,
    codeChallenge: params.codeChallenge,
    scope: opts.scope ?? (params.scope || undefined),
  });
  return { kind: "redirect", url: authorizeCallbackUrl(params.redirectUri, { code }, params.state) };
}
