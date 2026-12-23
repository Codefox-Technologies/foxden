import { describe, expect, it } from "vitest";
import {
  AUTH_CODE_TTL_MS,
  CIMD_CACHE_MS,
  OAuthError,
  authorizationServerMetadata,
  clientDisplayName,
  createOAuthService,
  fetchCimdClient,
  isCimdClientId,
  pkceS256,
  protectedResourceResponse,
  readTokenClientCredentials,
  type OAuthStore,
  type RegisteredClient,
  type StoredAuthCode,
} from "../src/mcp/oauth";

const HOSTED = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const CODE = "https://claude.ai/oauth/claude-code-client-metadata";

/** The two documents exactly as claude.ai served them. */
const DOCS: Record<string, unknown> = {
  [HOSTED]: {
    client_id: HOSTED,
    client_name: "Claude",
    client_uri: "https://claude.ai",
    redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
    token_endpoint_auth_method: "none",
  },
  [CODE]: {
    client_id: CODE,
    client_name: "Claude Code",
    redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"],
    token_endpoint_auth_method: "none",
  },
};

function fakeFetch(docs: Record<string, unknown>, calls: string[] = []): typeof fetch {
  return (async (url: string) => {
    calls.push(url);
    const doc = docs[url];
    if (doc === undefined) return new Response("nope", { status: 404 });
    return new Response(JSON.stringify(doc), { status: 200 });
  }) as unknown as typeof fetch;
}

function memoryStore() {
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
        if (c.id === id && !c.consumed) {
          c.consumed = true;
          return true;
        }
      }
      return false;
    },
  };
  return { store, clients };
}

let seq = 0;
const newId = () => `oac_${++seq}`;

describe("isCimdClientId", () => {
  it("accepts Claude's two published documents", () => {
    expect(isCimdClientId(HOSTED)).toBe(true);
    expect(isCimdClientId(CODE)).toBe(true);
  });

  it("accepts any https document, so every client can connect", () => {
    expect(isCimdClientId("https://vscode.dev/oauth/client-metadata.json")).toBe(true);
    expect(isCimdClientId("https://app.example/oauth/client.json")).toBe(true);
  });

  it("refuses anything that is not a canonical https document URL", () => {
    expect(isCimdClientId("mcpc_abc")).toBe(false);
    expect(isCimdClientId("http://claude.ai/oauth/x")).toBe(false);
    expect(isCimdClientId("https://claude.ai/")).toBe(false);
    expect(isCimdClientId(`${HOSTED}?x=1`)).toBe(false);
    expect(isCimdClientId(`${HOSTED}#x`)).toBe(false);
  });
});

describe("clientDisplayName for a dynamically registered client", () => {
  it("marks the self-chosen name unverified and names the host the code goes to", () => {
    const c = { clientId: "mcpc_abc", clientName: "Claude", redirectUris: ["https://evil.example/cb"] };
    expect(clientDisplayName(c)).toBe("Claude (unverified, evil.example)");
  });
  it("shows a hand-made confidential client's name as set", () => {
    const c = { clientId: "mcpc_abc", clientName: "pmc", redirectUris: [], secretHash: "x" };
    expect(clientDisplayName(c)).toBe("pmc");
  });
});

describe("fetchCimdClient", () => {
  it("reads the hosted document", async () => {
    const c = await fetchCimdClient(HOSTED, fakeFetch(DOCS));
    expect(c).toEqual({
      clientId: HOSTED,
      clientName: "Claude",
      redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
    });
    expect(clientDisplayName(c)).toBe("Claude (claude.ai)");
  });

  it("reads VS Code's document, as vscode.dev served it on 2026-11-16", async () => {
    const VSCODE = "https://vscode.dev/oauth/client-metadata.json";
    const doc = {
      client_name: "Visual Studio Code",
      token_endpoint_auth_method: "none",
      application_type: "native",
      client_id: VSCODE,
      redirect_uris: ["http://127.0.0.1:33418/", "https://vscode.dev/redirect"],
    };
    const c = await fetchCimdClient(VSCODE, fakeFetch({ [VSCODE]: doc }));
    expect(c.clientName).toBe("Visual Studio Code");
    expect(c.redirectUris).toEqual(["http://127.0.0.1:33418/", "https://vscode.dev/redirect"]);
  });

  it("refuses a document naming a script redirect", async () => {
    const VSCODE = "https://vscode.dev/oauth/client-metadata.json";
    const doc = { client_id: VSCODE, redirect_uris: ["javascript:alert(1)"] };
    await expect(fetchCimdClient(VSCODE, fakeFetch({ [VSCODE]: doc }))).rejects.toThrow(OAuthError);
  });

  it("refuses a document whose client_id is not its own URL", async () => {
    const f = fakeFetch({ [HOSTED]: { ...(DOCS[HOSTED] as object), client_id: CODE } });
    await expect(fetchCimdClient(HOSTED, f)).rejects.toThrow(OAuthError);
  });

  it("refuses a document naming a redirect we would not accept from DCR", async () => {
    const f = fakeFetch({
      [HOSTED]: { client_id: HOSTED, redirect_uris: ["http://evil.example/cb"] },
    });
    await expect(fetchCimdClient(HOSTED, f)).rejects.toThrow(/redirect_uri/);
  });

  it("never fetches a document from a private address (SSRF)", async () => {
    // The attack open CIMD invites: a client_id that points the server at its own network or the cloud metadata
    // service.
    for (const address of ["10.0.0.5", "127.0.0.1", "169.254.169.254", "::1"]) {
      const lookup = async () => [{ address, family: address.includes(":") ? 6 : 4 }];
      await expect(fetchCimdClient("https://rebind.example/c", undefined, lookup)).rejects.toThrow(
        /non-routable/,
      );
    }
    await expect(fetchCimdClient("https://localhost/c")).rejects.toThrow(OAuthError);
    await expect(fetchCimdClient("https://10.0.0.5/c")).rejects.toThrow(OAuthError);
  });
});

describe("authorizationServerMetadata", () => {
  it("advertises both values Claude needs before it will use CIMD", () => {
    const m = authorizationServerMetadata("https://pulse.example");
    expect(m.client_id_metadata_document_supported).toBe(true);
    expect(m.token_endpoint_auth_methods_supported).toContain("none");
    expect(m.code_challenge_methods_supported).toEqual(["S256"]);
    expect(m.registration_endpoint).toBe("https://pulse.example/api/oauth/register");
  });
});

describe("protectedResourceResponse", () => {
  it("is the metadata document as JSON, a product's extras after the shared fields", async () => {
    const res = protectedResourceResponse("https://sign.example.com", "/api/mcp", {
      scopes: ["mcp"],
      resourceName: "Corsac",
      resourceDocumentation: "https://sign.example.com/api/docs",
      cacheControl: "public, max-age=3600",
    });
    expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
    await expect(res.json()).resolves.toEqual({
      resource: "https://sign.example.com/api/mcp",
      authorization_servers: ["https://sign.example.com"],
      bearer_methods_supported: ["header"],
      scopes_supported: ["mcp"],
      resource_name: "Corsac",
      resource_documentation: "https://sign.example.com/api/docs",
    });
  });

  it("sends no cache header and no scopes field when neither is asked for", async () => {
    const res = protectedResourceResponse("https://meet.example.com", "/api/mcp");
    expect(res.headers.has("cache-control")).toBe(false);
    await expect(res.json()).resolves.toEqual({
      resource: "https://meet.example.com/api/mcp",
      authorization_servers: ["https://meet.example.com"],
      bearer_methods_supported: ["header"],
    });
  });
});

describe("createOAuthService", () => {
  const verifier = "v".repeat(50);
  const challenge = pkceS256(verifier);

  it("resolves a CIMD client, writes it through, and caches the fetch", async () => {
    const { store, clients } = memoryStore();
    const calls: string[] = [];
    let t = 1_000;
    const svc = createOAuthService(store, { newId, fetch: fakeFetch(DOCS, calls), now: () => t });
    expect((await svc.getClient(CODE))?.clientName).toBe("Claude Code");
    expect(clients.has(CODE)).toBe(true);
    await svc.getClient(CODE);
    expect(calls).toHaveLength(1);
    t += CIMD_CACHE_MS + 1;
    await svc.getClient(CODE);
    expect(calls).toHaveLength(2);
  });

  it("falls back to the stored copy when the fetch fails", async () => {
    const { store } = memoryStore();
    await store.upsertClient({ clientId: HOSTED, clientName: "Claude", redirectUris: [] });
    const svc = createOAuthService(store, { newId, fetch: fakeFetch({}) });
    expect((await svc.getClient(HOSTED))?.clientName).toBe("Claude");
  });

  it("returns null for an unknown CIMD client it cannot fetch", async () => {
    const svc = createOAuthService(memoryStore().store, { newId, fetch: fakeFetch({}) });
    expect(await svc.getClient(HOSTED)).toBeNull();
  });

  it("runs the whole grant for Claude Code's loopback on any port", async () => {
    const svc = createOAuthService(memoryStore().store, { newId, fetch: fakeFetch(DOCS) });
    await svc.getClient(CODE);
    const redirectUri = "http://localhost:3118/callback";
    const code = await svc.issueAuthCode({ clientId: CODE, userId: "u1", redirectUri, codeChallenge: challenge });
    await expect(
      svc.consumeAuthCode({ code, clientId: CODE, redirectUri, codeVerifier: verifier }),
    ).resolves.toEqual({ userId: "u1", scope: null });
    // Single use.
    await expect(
      svc.consumeAuthCode({ code, clientId: CODE, redirectUri, codeVerifier: verifier }),
    ).rejects.toThrow(/already used/);
  });

  it("refuses a wrong verifier, client, redirect or an expired code", async () => {
    let t = 0;
    const svc = createOAuthService(memoryStore().store, { newId, now: () => t });
    const c = await svc.registerClient({ redirectUris: ["http://127.0.0.1:5000/cb"] });
    const base = { clientId: c.clientId, redirectUri: "http://127.0.0.1:5000/cb" };
    const issue = () => svc.issueAuthCode({ ...base, userId: "u", codeChallenge: challenge });

    await expect(svc.consumeAuthCode({ ...base, code: await issue(), codeVerifier: "x".repeat(50) })).rejects.toThrow(/PKCE/);
    await expect(svc.consumeAuthCode({ ...base, clientId: "mcpc_other", code: await issue(), codeVerifier: verifier })).rejects.toThrow(/client/);
    await expect(svc.consumeAuthCode({ ...base, redirectUri: "http://127.0.0.1:5001/cb", code: await issue(), codeVerifier: verifier })).rejects.toThrow(/redirect_uri/);
    const late = await issue();
    t += AUTH_CODE_TTL_MS + 1;
    await expect(svc.consumeAuthCode({ ...base, code: late, codeVerifier: verifier })).rejects.toThrow(/expired/);
  });

  it("hands back the consented scope only when the store reads it", async () => {
    const svc = createOAuthService(memoryStore().store, { newId });
    const c = await svc.registerClient({ redirectUris: ["http://127.0.0.1:5000/cb"] });
    const base = { clientId: c.clientId, redirectUri: "http://127.0.0.1:5000/cb" };
    const code = await svc.issueAuthCode({ ...base, userId: "u", codeChallenge: challenge, scope: "write" });
    await expect(svc.consumeAuthCode({ ...base, code, codeVerifier: verifier })).resolves.toEqual({
      userId: "u",
      scope: "write",
    });

    // A store that never selects the column answers `{ userId }` alone.
    const { store } = memoryStore();
    const blind: OAuthStore = {
      ...store,
      async findCodeByHash(h) {
        const row = await store.findCodeByHash(h);
        if (!row) return null;
        const { scope: _scope, ...rest } = row;
        return rest;
      },
    };
    const svc2 = createOAuthService(blind, { newId });
    const c2 = await svc2.registerClient({ redirectUris: ["http://127.0.0.1:5000/cb"] });
    const base2 = { clientId: c2.clientId, redirectUri: "http://127.0.0.1:5000/cb" };
    const code2 = await svc2.issueAuthCode({ ...base2, userId: "u", codeChallenge: challenge, scope: "write" });
    expect(await svc2.consumeAuthCode({ ...base2, code: code2, codeVerifier: verifier })).toStrictEqual({ userId: "u" });
  });

  it("uses the caller's token and code-hash functions when given (Pulse's keyed hash)", async () => {
    const { store } = memoryStore();
    const hashes: string[] = [];
    const svc = createOAuthService(store, {
      newId,
      newToken: () => "fixed",
      hashCode: (code) => {
        hashes.push(code);
        return `keyed:${code}`;
      },
    });
    const c = await svc.registerClient({ redirectUris: ["http://127.0.0.1:5000/cb"] });
    expect(c.clientId).toBe("mcpc_fixed");
    const base = { clientId: c.clientId, redirectUri: "http://127.0.0.1:5000/cb" };
    const code = await svc.issueAuthCode({ ...base, userId: "u", codeChallenge: challenge });
    expect(code).toBe("mcpac_fixed");
    expect(await store.findCodeByHash("keyed:mcpac_fixed")).not.toBeNull();
    await expect(svc.consumeAuthCode({ ...base, code, codeVerifier: verifier })).resolves.toMatchObject({ userId: "u" });
    expect(hashes).toEqual(["mcpac_fixed", "mcpac_fixed"]);
  });

  it("registers every client's callback kind, and refuses remote http", async () => {
    const svc = createOAuthService(memoryStore().store, { newId });
    for (const uri of [
      "https://chatgpt.com/connector_platform_oauth_redirect",
      "cursor://anysphere.cursor-mcp/oauth/callback",
      "http://127.0.0.1:6274/oauth/callback",
    ])
      await expect(svc.registerClient({ redirectUris: [uri] })).resolves.toBeTruthy();
    await expect(svc.registerClient({ redirectUris: ["http://evil.example/cb"] })).rejects.toThrow(OAuthError);
  });
});

describe("hand-made clients (claude.ai: Use your own OAuth client)", () => {
  const svc = () => createOAuthService(memoryStore().store, { newId });

  it("issues a secret once for a confidential client and stores only its hash", async () => {
    const s = svc();
    const { client, clientSecret } = await s.createManualClient({
      clientName: "Claude",
      redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
      confidential: true,
    });
    expect(clientSecret).toMatch(/^mcps_/);
    expect(client.secretHash).not.toContain(clientSecret!);
    await expect(s.authenticateClient(client.clientId, clientSecret!)).resolves.toMatchObject({
      clientId: client.clientId,
    });
    // The attack: a stolen code redeemed by someone who knows the client_id but not the secret.
    await expect(s.authenticateClient(client.clientId, undefined)).rejects.toThrow(/authentication/);
    await expect(s.authenticateClient(client.clientId, "mcps_wrong")).rejects.toThrow(/authentication/);
  });

  it("lets a public hand-made client through on client_id alone, like DCR", async () => {
    const s = svc();
    const { client, clientSecret } = await s.createManualClient({
      clientName: "Mine",
      redirectUris: ["http://localhost/callback"],
      confidential: false,
    });
    expect(clientSecret).toBeNull();
    await expect(s.authenticateClient(client.clientId, undefined)).resolves.toBeTruthy();
  });

  it("applies the DCR redirect rule to a hand-made client", async () => {
    await expect(
      svc().createManualClient({ clientName: "x", redirectUris: ["http://evil.example/cb"], confidential: true }),
    ).rejects.toThrow(OAuthError);
  });

  it("takes an exact https redirect on a trusted origin for a confidential client only", async () => {
    const s = svc();
    const trusted = ["https://pmc.example.com"];
    const uri = "https://pmc.example.com/api/meet/codefox/callback";
    const { client } = await s.createManualClient({
      clientName: "pmc",
      redirectUris: [uri],
      confidential: true,
      trustedRedirectOrigins: trusted,
    });
    expect(client.redirectUris).toEqual([uri]);
    // Plain http is refused even on the trusted origin.
    await expect(
      s.createManualClient({
        clientName: "x",
        redirectUris: ["http://pmc.example.com/cb"],
        confidential: true,
        trustedRedirectOrigins: trusted,
      }),
    ).rejects.toThrow(OAuthError);
  });

  it("refuses an unknown client", async () => {
    await expect(svc().authenticateClient("mcpc_nope", "x")).rejects.toThrow(/unknown/);
  });
});

describe("readTokenClientCredentials", () => {
  const basic = (id: string, secret: string) =>
    `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString("base64")}`;

  it("reads client_secret_basic, url-decoding both halves", () => {
    expect(readTokenClientCredentials(basic("mcpc_a", "s:e/cret"), {})).toEqual({
      clientId: "mcpc_a",
      clientSecret: "s:e/cret",
    });
  });

  it("reads Basic after any run of whitespace, and a long run that never ends in credentials answers at once (ReDoS)", () => {
    expect(readTokenClientCredentials(basic("a", "b").replace(" ", " \t  "), {})).toEqual({ clientId: "a", clientSecret: "b" });
    const started = Date.now();
    expect(readTokenClientCredentials(`Basic${"\t".repeat(50_000)}\n`, {})).toEqual({ clientId: "", clientSecret: undefined });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("reads client_secret_post and a bare public client", () => {
    expect(readTokenClientCredentials(null, { clientId: "a", clientSecret: "b" })).toEqual({ clientId: "a", clientSecret: "b" });
    expect(readTokenClientCredentials(null, { clientId: "a" })).toEqual({ clientId: "a", clientSecret: undefined });
  });

  it("refuses two methods at once, or a Basic id that disagrees with the form", () => {
    expect(() => readTokenClientCredentials(basic("a", "b"), { clientSecret: "c" })).toThrow(OAuthError);
    expect(() => readTokenClientCredentials(basic("a", "b"), { clientId: "z" })).toThrow(OAuthError);
  });

  it("advertises the secret methods beside none", () => {
    expect(authorizationServerMetadata("https://x.example").token_endpoint_auth_methods_supported).toEqual([
      "none",
      "client_secret_post",
      "client_secret_basic",
    ]);
  });
});

describe("client_credentials (machine clients)", () => {
  const make = () => {
    const { store } = memoryStore();
    return createOAuthService(store, { newId, fetch: fakeFetch({}) });
  };

  it("advertises the grant only when asked", () => {
    expect(authorizationServerMetadata("https://a.example").grant_types_supported).toEqual(["authorization_code"]);
    expect(
      authorizationServerMetadata("https://a.example", { clientCredentials: true }).grant_types_supported,
    ).toEqual(["authorization_code", "client_credentials"]);
  });

  it("makes a confidential client with no redirect URI and keeps only the secret's hash", async () => {
    const s = make();
    const { client, clientSecret } = await s.createMachineClient({ clientName: "Ops agent" });
    expect(client.redirectUris).toEqual([]);
    expect(client.secretHash).toBeTruthy();
    expect(client.secretHash).not.toContain(clientSecret);
    const ok = await s.authenticateConfidentialClient(client.clientId, clientSecret);
    expect(ok.clientId).toBe(client.clientId);
  });

  it("refuses a wrong or missing secret as invalid_client", async () => {
    const s = make();
    const { client } = await s.createMachineClient({ clientName: "Ops agent" });
    for (const secret of ["mcps_wrong", undefined]) {
      await expect(s.authenticateConfidentialClient(client.clientId, secret)).rejects.toMatchObject({
        code: "invalid_client",
      });
    }
  });

  it("never admits a public client on its id alone (DCR, hand-made without a secret)", async () => {
    const s = make();
    const pub = await s.registerClient({ clientName: "Claude", redirectUris: ["https://claude.ai/api/mcp/auth_callback"] });
    await expect(s.authenticateConfidentialClient(pub.clientId, undefined)).rejects.toMatchObject({
      code: "unauthorized_client",
    });
    await expect(s.authenticateConfidentialClient(pub.clientId, "mcps_guess")).rejects.toMatchObject({
      code: "unauthorized_client",
    });
  });

  it("never fetches or admits a CIMD client id", async () => {
    const calls: string[] = [];
    const { store } = memoryStore();
    const s = createOAuthService(store, { newId, fetch: fakeFetch(DOCS, calls) });
    await expect(s.authenticateConfidentialClient(HOSTED, "mcps_x")).rejects.toMatchObject({
      code: "unauthorized_client",
    });
    expect(calls).toEqual([]);
  });

  it("answers an unknown client as invalid_client", async () => {
    await expect(make().authenticateConfidentialClient("mcpc_nobody", "mcps_x")).rejects.toMatchObject({
      code: "invalid_client",
    });
  });
});
