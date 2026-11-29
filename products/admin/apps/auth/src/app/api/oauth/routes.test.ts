import { beforeEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import {
  createOAuthService,
  pkceS256,
  type OAuthStore,
  type RegisteredClient,
  type StoredAuthCode,
} from "@codefox/shared/mcp/oauth.ts";

/**
 * The OAuth routes in front of the `foxden` gateway (`/api/suite/mcp`), end to
 * end over the real shared grant logic with an in-memory store standing in for
 * the two tables (the drizzle adapter itself is exercised in
 * tests/integration/mcp-oauth.test.ts).
 *
 * What these pin is Admin's half: the discovery documents point at this
 * origin's endpoints, the 401 names them, a redeemed code becomes a `cfs_` key
 * minted by `createSuiteKey` for the identity that consented (the console's own
 * `/api/mcp` and its `cfa_` keys were retired), and a person who
 * lost every grant in between gets nothing.
 */

const ORIGIN = "https://admin.example.com";
vi.mock("server-only", () => ({}));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/config/env", () => ({ env: () => ({ MCP_DISABLED: undefined, APP_ORIGIN: ORIGIN }) }));

const HOSTED = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const fetchCalls: string[] = [];
const fakeFetch = (async (url: string) => {
  fetchCalls.push(url);
  if (url !== HOSTED) return new Response("nope", { status: 404 });
  return new Response(
    JSON.stringify({ client_id: HOSTED, client_name: "Claude", redirect_uris: [CALLBACK] }),
    { status: 200 },
  );
}) as unknown as typeof fetch;

const clients = new Map<string, RegisteredClient>();
const codes = new Map<string, StoredAuthCode & { codeHash: string; consumed: boolean }>();
const store: OAuthStore = {
  async insertClient(c) {
    clients.set(c.clientId, c);
  },
  async upsertClient(c) {
    clients.set(c.clientId, c);
  },
  async findClient(id) {
    return clients.get(id) ?? null;
  },
  async insertCode(row) {
    codes.set(row.codeHash, { ...row, consumed: false });
  },
  async findCodeByHash(h) {
    return codes.get(h) ?? null;
  },
  async claimCode(id) {
    for (const c of codes.values()) {
      if (c.id === id && !c.consumed) return (c.consumed = true);
    }
    return false;
  },
};
let seq = 0;
const service = createOAuthService(store, { newId: () => `mca_${++seq}`, fetch: fakeFetch });
vi.mock("@/modules/mcp-oauth/instance", () => ({ mcpOAuth: service }));

const createSuiteKey = vi.fn();
const authenticateSuiteKey = vi.fn(async (..._args: unknown[]) => null);
vi.mock("@/modules/mcp-keys/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/mcp-keys/service")>();
  return {
    ...actual,
    createSuiteKey: (...args: unknown[]) => createSuiteKey(...args),
    authenticateSuiteKey: (...args: unknown[]) => authenticateSuiteKey(...args),
  };
});
// `codeScope` reads the burned code's row; here, the in-memory store's copy.
vi.mock("@/modules/mcp-oauth/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/mcp-oauth/service")>();
  return {
    ...actual,
    codeScope: async (_db: unknown, code: string) => {
      const row = codes.get(sha256Hex(code)) as { scope?: string | null } | undefined;
      return row ? "suite" : null;
    },
  };
});

const token = await import("./token/route");
const register = await import("./register/route");
const asMeta = await import("./metadata/authorization-server/route");
const suiteMeta = await import("./metadata/protected-resource/suite/route");
const suiteMcp = await import("../suite/mcp/route");
const { McpKeyRefused } = await import("@/modules/mcp-keys/service");

const VERIFIER = "v".repeat(64);

async function codeFor(identityId: string, scope?: string): Promise<string> {
  const client = await service.getClient(HOSTED);
  if (!client) throw new Error("CIMD client did not resolve");
  return service.issueAuthCode({
    clientId: HOSTED,
    userId: identityId,
    redirectUri: CALLBACK,
    codeChallenge: pkceS256(VERIFIER),
    scope,
  });
}

function exchange(fields: Record<string, string>, headers: Record<string, string> = {}) {
  return token.POST(
    new Request(`${ORIGIN}/api/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams(fields).toString(),
    }),
  );
}

beforeEach(() => {
  authenticateSuiteKey.mockClear();
  createSuiteKey.mockReset().mockResolvedValue({ token: "cfs_minted", row: {} });
});

describe("discovery", () => {
  it("the suite gateway's 401 names its own resource document and the suite scope", async () => {
    const res = await suiteMcp.POST(new Request(`${ORIGIN}/api/suite/mcp`, { method: "POST", body: "{}" }));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      `Bearer realm="foxden", resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/suite/mcp", scope="suite"`,
    );
  });

  it("the suite resource document names the gateway URL, this server, and scope suite", async () => {
    expect(await suiteMeta.GET().json()).toEqual({
      resource: `${ORIGIN}/api/suite/mcp`,
      authorization_servers: [ORIGIN],
      bearer_methods_supported: ["header"],
      scopes_supported: ["suite"],
    });
  });

  it("authorization-server metadata advertises CIMD and the MCP endpoints, not the IdP's", async () => {
    const meta = await asMeta.GET(new Request("http://localhost/.well-known/oauth-authorization-server")).json();
    expect(meta).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/authorize`,
      token_endpoint: `${ORIGIN}/api/oauth/token`,
      registration_endpoint: `${ORIGIN}/api/oauth/register`,
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      client_id_metadata_document_supported: true,
      scopes_supported: ["suite"],
    });
  });
});

describe("POST /api/oauth/token", () => {
  it("mints a cfs_ key for the consenting identity, labelled after the CIMD client", async () => {
    const code = await codeFor("idn_owner");
    const res = await exchange({
      grant_type: "authorization_code",
      code,
      client_id: HOSTED,
      redirect_uri: CALLBACK,
      code_verifier: VERIFIER,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ access_token: "cfs_minted", token_type: "Bearer", scope: "suite" });
    expect(createSuiteKey).toHaveBeenCalledWith(
      {},
      { identityId: "idn_owner", label: "OAuth · Claude (claude.ai)", actorIdentityId: "idn_owner" },
    );
  });

  it("mints a cfs_ key even for a code stored with the retired console scope, whatever the request asks", async () => {
    const code = await codeFor("idn_member", "mcp");
    const res = await exchange({
      grant_type: "authorization_code",
      code,
      client_id: HOSTED,
      redirect_uri: CALLBACK,
      code_verifier: VERIFIER,
      // What the client asks for here is ignored: the code's own row decides.
      scope: "mcp",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ access_token: "cfs_minted", token_type: "Bearer", scope: "suite" });
    expect(createSuiteKey).toHaveBeenCalledWith(
      {},
      { identityId: "idn_member", label: "OAuth · Claude (claude.ai)", actorIdentityId: "idn_member" },
    );
  });

  it("hands nothing to a suite consenter who lost every grant before the exchange", async () => {
    createSuiteKey.mockRejectedValue(new McpKeyRefused("no_app_access", "no grants"));
    const code = await codeFor("idn_gone", "suite");
    const res = await exchange({
      grant_type: "authorization_code",
      code,
      client_id: HOSTED,
      redirect_uri: CALLBACK,
      code_verifier: VERIFIER,
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "invalid_grant",
      error_description: "this account no longer has access to any Codefox app",
    });
  });

  it("refuses a replayed code", async () => {
    const code = await codeFor("idn_owner");
    const fields = {
      grant_type: "authorization_code",
      code,
      client_id: HOSTED,
      redirect_uri: CALLBACK,
      code_verifier: VERIFIER,
    };
    expect((await exchange(fields)).status).toBe(200);
    const again = await exchange(fields);
    expect(again.status).toBe(400);
    expect(await again.json()).toMatchObject({ error: "invalid_grant" });
    expect(createSuiteKey).toHaveBeenCalledTimes(1);
  });

  it("refuses a wrong PKCE verifier without minting", async () => {
    const code = await codeFor("idn_owner");
    const res = await exchange({
      grant_type: "authorization_code",
      code,
      client_id: HOSTED,
      redirect_uri: CALLBACK,
      code_verifier: "w".repeat(64),
    });
    expect(await res.json()).toMatchObject({ error: "invalid_grant" });
    expect(createSuiteKey).not.toHaveBeenCalled();
  });

  it("refuses any grant type but authorization_code", async () => {
    const res = await exchange({ grant_type: "refresh_token", refresh_token: "x" });
    expect(await res.json()).toMatchObject({ error: "unsupported_grant_type" });
  });
});

describe("POST /api/oauth/token — a client made by hand", () => {
  const basic = (id: string, secret: string) =>
    `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString("base64")}`;

  async function handMade(confidential: boolean) {
    const { client, clientSecret } = await service.createManualClient({
      clientName: "Ops Claude",
      redirectUris: [CALLBACK],
      confidential,
    });
    const code = await service.issueAuthCode({
      clientId: client.clientId,
      userId: "idn_owner",
      redirectUri: CALLBACK,
      codeChallenge: pkceS256(VERIFIER),
    });
    const fields = {
      grant_type: "authorization_code",
      code,
      client_id: client.clientId,
      redirect_uri: CALLBACK,
      code_verifier: VERIFIER,
    };
    return { clientId: client.clientId, clientSecret: clientSecret!, fields };
  }

  it("refuses a confidential client with no secret as 401 invalid_client, without spending the code", async () => {
    const { clientId, clientSecret, fields } = await handMade(true);
    const res = await exchange(fields);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe('Basic realm="codefox-admin"');
    expect(await res.json()).toMatchObject({ error: "invalid_client" });
    expect(createSuiteKey).not.toHaveBeenCalled();
    // The code survived the refusal: the same code redeems once the secret is right.
    const ok = await exchange(fields, { authorization: basic(clientId, clientSecret) });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ access_token: "cfs_minted", token_type: "Bearer", scope: "suite" });
  });

  it("refuses a wrong secret, by Basic or in the form", async () => {
    const { clientId, fields } = await handMade(true);
    const viaBasic = await exchange(fields, { authorization: basic(clientId, "mcps_wrong") });
    expect(viaBasic.status).toBe(401);
    const viaForm = await exchange({ ...fields, client_secret: "mcps_wrong" });
    expect(viaForm.status).toBe(401);
    expect(await viaForm.json()).toMatchObject({ error: "invalid_client" });
    expect(createSuiteKey).not.toHaveBeenCalled();
  });

  it("accepts the secret in the form (client_secret_post), labelled after the hand-made name", async () => {
    const { clientSecret, fields } = await handMade(true);
    const res = await exchange({ ...fields, client_secret: clientSecret });
    expect(res.status).toBe(200);
    expect(createSuiteKey).toHaveBeenCalledWith(
      {},
      { identityId: "idn_owner", label: "OAuth · Ops Claude", actorIdentityId: "idn_owner" },
    );
  });

  it("refuses two authentication methods at once", async () => {
    const { clientId, clientSecret, fields } = await handMade(true);
    const res = await exchange({ ...fields, client_secret: clientSecret }, { authorization: basic(clientId, clientSecret) });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_request" });
  });

  it("lets a public hand-made client through on PKCE alone", async () => {
    const { fields } = await handMade(false);
    const res = await exchange(fields);
    expect(res.status).toBe(200);
  });

  it("answers an unknown client_id as 401 invalid_client", async () => {
    const res = await exchange({
      grant_type: "authorization_code",
      code: "x",
      client_id: "mcpc_nobody",
      redirect_uri: CALLBACK,
      code_verifier: VERIFIER,
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: "invalid_client" });
  });
});

describe("the credential headers on the gateway", () => {
  const post = (headers: Record<string, string>) =>
    suiteMcp.POST(new Request(`${ORIGIN}/api/suite/mcp`, { method: "POST", headers, body: "{}" }));

  it("reads a key from x-api-key and x-auth-token (Bearer-prefixed too)", async () => {
    expect((await post({ "x-api-key": "cfs_header" })).status).toBe(401);
    expect(authenticateSuiteKey).toHaveBeenLastCalledWith({}, "cfs_header");
    await post({ "x-auth-token": "Bearer cfs_token" });
    expect(authenticateSuiteKey).toHaveBeenLastCalledWith({}, "cfs_token");
  });

  it("never falls through from a present-but-bad Authorization header", async () => {
    const res = await post({ authorization: "Basic abc", "x-api-key": "cfs_header" });
    expect(res.status).toBe(401);
    expect(authenticateSuiteKey).not.toHaveBeenCalled();
  });
});

describe("POST /api/oauth/register", () => {
  const reg = (body: unknown, ip: string) =>
    register.POST(
      new Request(`${ORIGIN}/api/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": ip },
        body: JSON.stringify(body),
      }),
    );

  it("registers a Claude loopback client with no secret", async () => {
    const res = await reg({ client_name: "Claude Code", redirect_uris: ["http://localhost:33418/callback"] }, "10.0.0.1");
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(String(body.client_id)).toMatch(/^mcpc_/);
    expect(body.token_endpoint_auth_method).toBe("none");
    expect(body).not.toHaveProperty("client_secret");
  });

  it("refuses a redirect URI no client uses (remote http)", async () => {
    const res = await reg({ redirect_uris: ["http://evil.example/cb"] }, "10.0.0.2");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_redirect_uri" });
  });

  it("rate-limits one address after ten registrations", async () => {
    const body = { redirect_uris: ["http://127.0.0.1/callback"] };
    for (let i = 0; i < 10; i++) expect((await reg(body, "10.0.0.3")).status).toBe(201);
    expect((await reg(body, "10.0.0.3")).status).toBe(429);
    expect((await reg(body, "10.0.0.4")).status).toBe(201);
  });
});
