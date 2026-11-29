import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  OAuthError,
  createOAuthService,
  pkceS256,
  type OAuthService,
  type OAuthStore,
  type RegisteredClient,
  type StoredAuthCode,
} from "../src/mcp/oauth.ts";
import {
  REDIRECT_CONFIRM_FIELD,
  REGISTER_RATE_LIMIT,
  authorizeCallbackUrl,
  createAuthorizationServerMetadataRoute,
  createRegisterRoute,
  createTokenRoute,
  decideAuthorization,
} from "../src/mcp/oauth-routes.ts";

/**
 * The route factories over the REAL grant, with an in-memory store standing in
 * for a product's tables. What is pinned is the wire: the bodies, statuses and
 * headers every connected client already sees, and the security order (client
 * authenticated before the code is spent, a code spent once).
 */

const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "v".repeat(64);

function memoryStore(): OAuthStore {
  const clients = new Map<string, RegisteredClient>();
  const codes = new Map<string, StoredAuthCode & { codeHash: string; consumed: boolean }>();
  return {
    insertClient: async (c) => void clients.set(c.clientId, c),
    upsertClient: async (c) => void clients.set(c.clientId, c),
    findClient: async (id) => clients.get(id) ?? null,
    insertCode: async (row) => void codes.set(row.codeHash, { ...row, consumed: false }),
    findCodeByHash: async (h) => codes.get(h) ?? null,
    claimCode: async (id) => {
      for (const c of codes.values()) if (c.id === id && !c.consumed) return (c.consumed = true);
      return false;
    },
  };
}

let service: OAuthService;
beforeEach(() => {
  service = createOAuthService(memoryStore(), { newId: () => `oac_${Math.random()}` });
});

const tokenReq = (fields: Record<string, string>, headers: Record<string, string> = {}) =>
  new Request("https://app.example/api/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields).toString(),
  });

async function codeFor(userId = "u1") {
  const client = await service.registerClient({ clientName: "Claude", redirectUris: [CALLBACK] });
  const code = await service.issueAuthCode({
    clientId: client.clientId,
    userId,
    redirectUri: CALLBACK,
    codeChallenge: pkceS256(VERIFIER),
    scope: "mcp",
  });
  return { clientId: client.clientId, code };
}

const exchange = (clientId: string, code: string, extra: Record<string, string> = {}) =>
  tokenReq({
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_verifier: VERIFIER,
    ...extra,
  });

async function confidential() {
  const { client, clientSecret } = await service.createManualClient({
    clientName: "Mine",
    redirectUris: [CALLBACK],
    confidential: true,
  });
  const code = await service.issueAuthCode({
    clientId: client.clientId,
    userId: "u1",
    redirectUri: CALLBACK,
    codeChallenge: pkceS256(VERIFIER),
  });
  return { client, clientSecret: clientSecret!, code };
}

describe("createTokenRoute", () => {
  const mint = vi.fn();
  const cc = vi.fn();
  const build = (over: Partial<Parameters<typeof createTokenRoute>[0]> = {}) =>
    createTokenRoute({ realm: "demo", oauth: () => service, mint, ...over });

  beforeEach(() => {
    mint.mockReset().mockResolvedValue({ accessToken: "key_1", scope: "mcp" });
    cc.mockReset().mockResolvedValue({ accessToken: "agent_1", scope: "suite", expiresIn: 3600 });
  });

  it("exchanges a code for the product's token with the pinned body and headers", async () => {
    const { clientId, code } = await codeFor();
    const res = await build()(exchange(clientId, code));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ access_token: "key_1", token_type: "Bearer", scope: "mcp" });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("pragma")).toBe("no-cache");
    expect(mint).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u1", scope: "mcp", code, client: expect.objectContaining({ clientId }) }),
    );
  });

  it("refuses client_credentials to a public client: unauthorized_client, never a token", async () => {
    const { clientId } = await codeFor();
    const res = await build({ clientCredentials: { oauth: () => service, mint: cc } })(
      tokenReq({ grant_type: "client_credentials", client_id: clientId }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("unauthorized_client");
    expect(cc).not.toHaveBeenCalled();
  });

  it("serves client_credentials to a confidential client and reports expires_in", async () => {
    const { client, clientSecret } = await confidential();
    const res = await build({ clientCredentials: { oauth: () => service, mint: cc } })(
      tokenReq({ grant_type: "client_credentials", client_id: client.clientId, client_secret: clientSecret }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      access_token: "agent_1",
      token_type: "Bearer",
      expires_in: 3600,
      scope: "suite",
    });
  });

  it("treats client_credentials as unsupported unless the product opted in", async () => {
    const res = await build()(tokenReq({ grant_type: "client_credentials", client_id: "x" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("unsupported_grant_type");
    expect(body.error_description).toBe("unsupported grant_type: client_credentials");
  });

  it("refuses a code twice (single use)", async () => {
    const { clientId, code } = await codeFor();
    const route = build();
    expect((await route(exchange(clientId, code))).status).toBe(200);
    const again = await route(exchange(clientId, code));
    expect(again.status).toBe(400);
    expect((await again.json()).error).toBe("invalid_grant");
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it("refuses a wrong PKCE verifier and a different redirect_uri without minting", async () => {
    const a = await codeFor();
    const badPkce = await build()(exchange(a.clientId, a.code, { code_verifier: "w".repeat(64) }));
    expect((await badPkce.json()).error).toBe("invalid_grant");
    const b = await codeFor();
    const badRedirect = await build()(
      exchange(b.clientId, b.code, { redirect_uri: "https://claude.com/api/mcp/auth_callback" }),
    );
    expect((await badRedirect.json()).error).toBe("invalid_grant");
    expect(mint).not.toHaveBeenCalled();
  });

  it("answers a wrong client secret 401 with the Basic challenge, before the code is spent", async () => {
    const { client, clientSecret, code } = await confidential();
    const route = build();
    const wrong = await route(exchange(client.clientId, code, { client_secret: "nope" }));
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("www-authenticate")).toBe('Basic realm="demo"');
    expect((await wrong.json()).error).toBe("invalid_client");
    // The code survived the failed attempt and still redeems with the secret.
    const ok = await route(exchange(client.clientId, code, { client_secret: clientSecret }));
    expect(ok.status).toBe(200);
  });

  it("accepts the secret by HTTP Basic", async () => {
    const { client, clientSecret, code } = await confidential();
    const basic = `Basic ${Buffer.from(`${client.clientId}:${clientSecret}`).toString("base64")}`;
    const res = await build()(
      tokenReq(
        { grant_type: "authorization_code", code, redirect_uri: CALLBACK, code_verifier: VERIFIER },
        { authorization: basic },
      ),
    );
    expect(res.status).toBe(200);
  });

  it("refuses missing fields, an unknown grant and a non-form body", async () => {
    const missing = await build()(tokenReq({ grant_type: "authorization_code", code: "c" }));
    expect(missing.status).toBe(400);
    expect((await missing.json()).error).toBe("invalid_request");
    const grant = await build()(tokenReq({ grant_type: "password" }));
    expect((await grant.json()).error).toBe("unsupported_grant_type");
    const bare = await build()(
      new Request("https://app.example/api/oauth/token", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "x",
      }),
    );
    expect(bare.status).toBe(400);
    expect((await bare.json()).error).toBe("invalid_request");
  });

  it("surfaces an invalid_grant thrown by the product after the code is spent", async () => {
    mint.mockRejectedValue(new OAuthError("invalid_grant", "the approving account is no longer active"));
    const { clientId, code } = await codeFor();
    const res = await build()(exchange(clientId, code));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "invalid_grant",
      error_description: "the approving account is no longer active",
    });
  });

  it("answers an unexpected failure as server_error, never a framework 500", async () => {
    mint.mockRejectedValue(new Error("db down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { clientId, code } = await codeFor();
    const res = await build()(exchange(clientId, code));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "server_error" });
    spy.mockRestore();
  });

  it("is a 503 while the product's MCP surface is off", async () => {
    const res = await build({ disabled: () => true })(tokenReq({ grant_type: "authorization_code" }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "temporarily_unavailable" });
  });
});

describe("createRegisterRoute", () => {
  const regReq = (body: unknown) =>
    new Request("https://app.example/api/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const build = (allow: () => boolean | Promise<boolean> = () => true, disabled?: () => boolean) =>
    createRegisterRoute({ oauth: () => service, allow, disabled });

  it("registers a public client with the pinned body", async () => {
    const res = await build()(regReq({ client_name: "Claude", redirect_uris: [CALLBACK] }));
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.client_id).toMatch(/^mcpc_/);
    expect(body).toMatchObject({
      client_name: "Claude",
      redirect_uris: [CALLBACK],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
  });

  it("refuses a redirect_uri no client uses (remote http)", async () => {
    const res = await build()(regReq({ redirect_uris: ["http://evil.example/cb"] }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("invalid_redirect_uri");
  });

  it("refuses a non-JSON body, with no-store", async () => {
    const res = await build()(regReq("not json"));
    expect(res.status).toBe(400);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await res.json()).error).toBe("invalid_client_metadata");
  });

  it("is a 429 when the product's limiter says no, and the limit is ten per ten minutes", async () => {
    const res = await build(async () => false)(regReq({ redirect_uris: [CALLBACK] }));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({
      error: "temporarily_unavailable",
      error_description: "too many registrations",
    });
    expect(REGISTER_RATE_LIMIT).toEqual({ max: 10, windowMs: 600_000 });
  });

  it("is a 503 while the product's MCP surface is off", async () => {
    const res = await build(() => true, () => true)(regReq({ redirect_uris: [CALLBACK] }));
    expect(res.status).toBe(503);
  });

  it("answers an unexpected failure as server_error", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const route = createRegisterRoute({
      oauth: () => ({ registerClient: async () => Promise.reject(new Error("db down")) }),
      allow: () => true,
    });
    const res = await route(regReq({ redirect_uris: [CALLBACK] }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "server_error" });
    spy.mockRestore();
  });
});

describe("createAuthorizationServerMetadataRoute", () => {
  const req = new Request("https://app.example/.well-known/oauth-authorization-server");

  it("advertises the endpoints of the issuer, with the cache header only when asked", async () => {
    const route = createAuthorizationServerMetadataRoute({ issuer: () => "https://app.example", scopes: ["mcp"] });
    const res = route(req);
    const body = await res.json();
    expect(body.issuer).toBe("https://app.example");
    expect(body.token_endpoint).toBe("https://app.example/api/oauth/token");
    expect(body.scopes_supported).toEqual(["mcp"]);
    expect(body.code_challenge_methods_supported).toEqual(["S256"]);
    expect(body.client_id_metadata_document_supported).toBe(true);
    expect(res.headers.get("cache-control")).toBeNull();
    const cached = createAuthorizationServerMetadataRoute({
      issuer: () => "https://app.example",
      cacheControl: "public, max-age=3600",
    })(req);
    expect(cached.headers.get("cache-control")).toBe("public, max-age=3600");
  });
});

describe("decideAuthorization", () => {
  async function form(over: Record<string, string> = {}) {
    const client = await service.registerClient({ clientName: "Claude", redirectUris: [CALLBACK] });
    const f = new FormData();
    const fields: Record<string, string> = {
      client_id: client.clientId,
      redirect_uri: CALLBACK,
      code_challenge: pkceS256(VERIFIER),
      state: "s 1",
      scope: "mcp",
      decision: "allow",
      ...over,
    };
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    return { f, client };
  }

  it("issues a code bound to the person and sends it to the registered callback with state", async () => {
    const { f, client } = await form();
    const out = await decideAuthorization(service, f, { userId: "u1" });
    expect(out.kind).toBe("redirect");
    const url = new URL((out as { url: string }).url);
    expect(url.origin + url.pathname).toBe(CALLBACK);
    expect(url.searchParams.get("state")).toBe("s 1");
    const code = url.searchParams.get("code")!;
    // The code redeems for that person, with the scope that was consented to.
    const spent = await service.consumeAuthCode({
      code,
      clientId: client.clientId,
      redirectUri: CALLBACK,
      codeVerifier: VERIFIER,
    });
    expect(spent).toEqual({ userId: "u1", scope: "mcp" });
  });

  it("sends a Deny to the callback as access_denied and issues nothing", async () => {
    const { f } = await form({ decision: "deny" });
    const gate = vi.fn(async () => true);
    const out = await decideAuthorization(service, f, { userId: "u1", gate });
    expect(new URL((out as { url: string }).url).searchParams.get("error")).toBe("access_denied");
    expect(gate).not.toHaveBeenCalled();
  });

  it("refuses an unregistered redirect_uri (no open redirector), a missing challenge and an unknown client", async () => {
    const evil = await form({ redirect_uri: "https://evil.example/cb" });
    expect((await decideAuthorization(service, evil.f, { userId: "u1" })).kind).toBe("invalid");
    const bare = await form({ code_challenge: "" });
    expect((await decideAuthorization(service, bare.f, { userId: "u1" })).kind).toBe("invalid");
    const unknown = await form({ client_id: "mcpc_unknown" });
    expect((await decideAuthorization(service, unknown.f, { userId: "u1" })).kind).toBe("invalid");
  });

  describe("an unfamiliar callback needs the person's confirmation", () => {
    const EVIL = "https://evil.example/cb";
    async function dcrForm(redirectUri: string, extra: Record<string, string> = {}) {
      const client = await service.registerClient({ clientName: "Claude", redirectUris: [redirectUri] });
      const f = new FormData();
      const fields: Record<string, string> = {
        client_id: client.clientId,
        redirect_uri: redirectUri,
        code_challenge: pkceS256(VERIFIER),
        state: "s",
        scope: "mcp",
        decision: "allow",
        ...extra,
      };
      for (const [k, v] of Object.entries(fields)) f.set(k, v);
      return f;
    }

    it("refuses an Allow with no confirmation, or the wrong host, and issues nothing", async () => {
      const issue = vi.spyOn(service, "issueAuthCode");
      const none = await decideAuthorization(service, await dcrForm(EVIL), { userId: "u1" });
      expect(none.kind).toBe("invalid");
      const wrong = await decideAuthorization(
        service,
        await dcrForm(EVIL, { [REDIRECT_CONFIRM_FIELD]: "claude.ai" }),
        { userId: "u1" },
      );
      expect(wrong.kind).toBe("invalid");
      expect(issue).not.toHaveBeenCalled();
    });

    it("accepts an Allow that carries the callback's host", async () => {
      const out = await decideAuthorization(
        service,
        await dcrForm(EVIL, { [REDIRECT_CONFIRM_FIELD]: "evil.example" }),
        { userId: "u1" },
      );
      expect(out.kind).toBe("redirect");
      expect(new URL((out as { url: string }).url).searchParams.get("code")).toBeTruthy();
    });

    it("needs the scheme and host for a private-use scheme too", async () => {
      const cb = "cursor://anysphere.cursor-mcp/oauth/callback";
      expect((await decideAuthorization(service, await dcrForm(cb), { userId: "u1" })).kind).toBe("invalid");
      const ok = await decideAuthorization(
        service,
        await dcrForm(cb, { [REDIRECT_CONFIRM_FIELD]: "cursor://anysphere.cursor-mcp" }),
        { userId: "u1" },
      );
      expect(ok.kind).toBe("redirect");
    });

    it("does not ask a Deny for it", async () => {
      const out = await decideAuthorization(service, await dcrForm(EVIL, { decision: "deny" }), { userId: "u1" });
      expect(new URL((out as { url: string }).url).searchParams.get("error")).toBe("access_denied");
    });

    it("leaves a familiar Claude callback, a loopback one and a trusted origin unchanged", async () => {
      expect((await decideAuthorization(service, await dcrForm(CALLBACK), { userId: "u1" })).kind).toBe("redirect");
      expect(
        (await decideAuthorization(service, await dcrForm("http://127.0.0.1:5000/cb"), { userId: "u1" })).kind,
      ).toBe("redirect");
      expect(
        (
          await decideAuthorization(service, await dcrForm("https://pmc.example/cb"), {
            userId: "u1",
            trustedOrigins: ["https://pmc.example"],
          })
        ).kind,
      ).toBe("redirect");
    });
  });

  it("asks the gate only for an Allow and issues nothing when it says no", async () => {
    const { f } = await form();
    const issue = vi.spyOn(service, "issueAuthCode");
    const out = await decideAuthorization(service, f, { userId: "u1", gate: async () => false });
    expect(out.kind).toBe("refused");
    expect(issue).not.toHaveBeenCalled();
  });

  it("stores the product's normalised scope when it passes one", async () => {
    const { f, client } = await form({ scope: "  suite please" });
    const out = await decideAuthorization(service, f, { userId: "u1", scope: "suite" });
    const code = new URL((out as { url: string }).url).searchParams.get("code")!;
    const spent = await service.consumeAuthCode({
      code,
      clientId: client.clientId,
      redirectUri: CALLBACK,
      codeVerifier: VERIFIER,
    });
    expect(spent.scope).toBe("suite");
  });

  it("replaces a query parameter already on the callback instead of duplicating it", () => {
    const url = new URL(authorizeCallbackUrl("http://localhost:7/cb?state=old&x=1", { code: "c" }, "new"));
    expect(url.searchParams.getAll("state")).toEqual(["new"]);
    expect(url.searchParams.get("x")).toBe("1");
    expect(url.searchParams.get("code")).toBe("c");
  });
});
