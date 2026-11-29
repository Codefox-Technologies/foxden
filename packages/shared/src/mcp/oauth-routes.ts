/**
 * The HTTP layer around the suite's MCP authorization server, written once.
 *
 * `./oauth.ts` is the grant (DCR, CIMD, PKCE S256, single-use codes) over
 * Admin's tables. Admin, the one product that runs an authorization server
 * since the `foxden` gateway became the suite's only MCP server, wraps it in
 * four routes: the token endpoint, Dynamic Client Registration, the RFC 8414
 * metadata document and the consent decision. They live here so a second
 * authorization server, should one ever return, cannot drift from the first.
 *
 * A product hands each factory its own service and the one thing that is
 * genuinely its own: what the access token is (`mint`), who may register at
 * what rate (`allow`), which origin is the issuer. The factories return plain
 * `(Request) => Promise<Response>` handlers, so a route file is
 * `export const POST = createTokenRoute({ ... })` and nothing in this file
 * imports a framework.
 *
 * What stays the product's, on purpose: the access token itself, the gate
 * between consent and exchange, the session that tells the consent action who
 * is asking.
 *
 * Wire behaviour is the contract with every client that is already connected.
 * `tests/mcp-oauth-routes.test.ts` pins the bodies, statuses and headers.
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

/**
 * Anonymous registration is rate-limited per caller to bound table growth: a
 * client registers once per install, so ten in ten minutes is generous. Where
 * the counter lives is the product's (in memory, or Culpeo's table), the
 * number is the suite's.
 */
export const REGISTER_RATE_LIMIT = { max: 10, windowMs: 10 * 60_000 } as const;

/** Largest registration body read: a client's metadata is a few hundred bytes. */
const REGISTER_BODY_LIMIT = 16384;

const NO_STORE = { "cache-control": "no-store" } as const;

/**
 * An OAuth error response (RFC 6749 §5.2). A failed client authentication is a
 * 401 carrying the scheme the client may retry with; every other error keeps
 * the status it was given.
 */
export function oauthErrorResponse(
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
export interface TokenOAuth {
  authenticateClient(clientId: string, clientSecret: string | undefined): Promise<RegisteredClient>;
  consumeAuthCode(input: {
    code: string;
    clientId: string;
    redirectUri: string;
    codeVerifier: string;
  }): Promise<{ userId: string; scope?: string | null }>;
}

export interface MintedToken {
  accessToken: string;
  /** The `scope` the response reports. */
  scope: string;
  /** Seconds, for a token that expires. Omitted for a long-lived key, as before. */
  expiresIn?: number;
}

export interface TokenRouteOptions {
  /** The `realm` of the Basic challenge a failed client authentication carries. */
  realm: string;
  /** Resolved per request, so a product can build its service lazily. */
  oauth: () => TokenOAuth;
  /**
   * Turn a redeemed code into the product's access token. Runs after the code
   * is spent, so a refusal here (the approver was switched off since consent)
   * is a thrown `OAuthError("invalid_grant", ...)` and the code cannot be
   * retried into a key. `scope` is what the store read back with the code.
   */
  mint(ctx: {
    client: RegisteredClient;
    userId: string;
    scope: string | null | undefined;
    code: string;
  }): Promise<MintedToken>;
  /**
   * The unattended grant (RFC 6749 §4.4), offered only by a product that binds
   * a confidential client to a non-human principal (Admin's agents). Without
   * it `client_credentials` is an unsupported grant, as it is everywhere else.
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
 * `POST /api/oauth/token` for the authorization_code grant with PKCE (RFC 6749
 * §4.1.3, RFC 7636), and optionally client_credentials.
 *
 * The order is the security posture, and it is the order every product had:
 * the client is authenticated BEFORE the code is touched, so a confidential
 * client with a missing or wrong secret cannot spend a code; PKCE, redirect
 * match, expiry and single use are `consumeAuthCode`'s; every failure of the
 * grant is an `OAuthError` answered with its own code, anything unexpected is
 * logged and answered as `server_error`.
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
      // Before the code is touched: a confidential client with a missing or
      // wrong secret must not spend it. A public client passes on its id alone.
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
      // The secret first: nothing about what a client is bound to is learned
      // by a caller who cannot prove it holds the secret.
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
  /**
   * Whether this caller may register now; false is a 429. The product owns the
   * counter (and its caller address: each nginx sets a different hop), the
   * limit is `REGISTER_RATE_LIMIT`.
   */
  allow: (req: Request) => boolean | Promise<boolean>;
  /** True while the product's MCP surface is switched off: a 503. */
  disabled?: () => boolean;
}

const jsonNoStore = (body: unknown, status: number): Response =>
  Response.json(body, { status, headers: NO_STORE });

/**
 * `POST /api/oauth/register` (RFC 7591). Anonymous by definition, which is safe
 * only because of what a registration cannot do: it grants nothing (a person
 * still signs in and clicks Allow, and for a callback Codefox does not
 * recognise must also confirm the host it names), issues no secret, and the
 * shared redirect-URI rule refuses schemes a browser runs itself, remote http,
 * credentials and fragments. What it can do is grow a table, hence the limit.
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
   * The issuer, no trailing slash. Never a request's Host header (a document
   * that trusted it would hand a client an authorization server chosen by
   * whoever sent the request); the request is passed only for the one product
   * that derives its origin from the URL it was reached at.
   */
  issuer: (req: Request) => string;
  scopes?: readonly string[];
  refreshTokens?: boolean;
  clientCredentials?: boolean;
  /** The `cache-control` to send; omit for none, as the products that send none did. */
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
 * Where the client is told the outcome: its own registered `redirect_uri`, with
 * the outcome and `state` set as query parameters (an existing parameter of the
 * same name is replaced, never duplicated). Only ever called with a URI that
 * `validateAuthzRequest` accepted, so a tampered form cannot make this an open
 * redirector.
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
export async function validateAuthorizeForm(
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
 * The consent decision as the signed-in person: validate the posted form, send
 * a refusal to the client's callback, and otherwise (after the product's
 * `gate`, asked only for an Allow so a Deny never needs it) issue the code
 * bound to `userId`, the client, the redirect URI and the PKCE challenge.
 *
 * Who `userId` is, and what happens to an `invalid` or `refused` outcome (a
 * redirect to the consent page, a thrown error, the error screen), is the
 * product's: its session and its pages differ, the validation does not.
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
  // An unfamiliar callback (any non-loopback one off the familiar list) needs the
  // person's own confirmation, posted as the callback's display target. A hand-
  // posted form without it gets no code.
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
