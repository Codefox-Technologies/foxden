import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { serveMcpPost } from "@codefox/shared/mcp/server.ts";
import { SUITE_MCP_TOKEN_TYP } from "@codefox/shared/mcp/suite-token.ts";
import type { ApiKeyRow } from "@/lib/api/keys";
import { SUITE_GATEWAY_KEY_ID, createMcpAuthenticate, type SuiteAuthOptions } from "./suite-auth";

const ISSUER = "https://admin.example.com";
const USERS: Record<string, { id: string; name?: string; deactivatedAt: Date | null }> = {
  usr_alice: { id: "usr_alice", deactivatedAt: null },
  usr_agent: { id: "usr_agent", name: "Your agent", deactivatedAt: null },
  usr_gone: { id: "usr_gone", deactivatedAt: new Date("2026-09-01") },
};

let privateKey: CryptoKey;
let kid: string;
let jwksFetch: typeof fetch;

beforeAll(async () => {
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  privateKey = pair.privateKey as CryptoKey;
  const jwk = await exportJWK(pair.publicKey);
  kid = await calculateJwkThumbprint(jwk);
  const body = JSON.stringify({ keys: [{ ...jwk, kid, alg: "EdDSA", use: "sig" }] });
  jwksFetch = (async () =>
    new Response(body, { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
});

async function sign(opts: { typ?: string; aud?: string; appUserId?: string | null } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims: Record<string, unknown> = {
    email: "alice@example.com",
    name: "Alice",
    orgId: "org_codefox",
    app_role: "member",
    grants: [{ app: "corsac", role: "member" }],
  };
  if (opts.appUserId !== null) claims.app_user_id = opts.appUserId ?? "usr_alice";
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid, typ: opts.typ ?? SUITE_MCP_TOKEN_TYP })
    .setIssuer(ISSUER)
    .setAudience(opts.aud ?? "corsac")
    .setSubject("idn_alice")
    .setIssuedAt(now)
    .setExpirationTime(now + 30)
    .setJti(crypto.randomUUID())
    .sign(privateKey);
}

function build(overrides: Partial<SuiteAuthOptions> = {}) {
  const authenticate = createMcpAuthenticate({
    issuer: () => ISSUER,
    findUser: async (id) => USERS[id] ?? null,
    allowAccess: async () => true,
    fetchImpl: jwksFetch,
    ...overrides,
  });
  return { authenticate };
}

const post = (bearer: string) =>
  new Request("https://sign.example.com/api/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });

/** Through the real transport, configured as the route is (no resourceOrigin). */
function serve(authenticate: ReturnType<typeof createMcpAuthenticate>, bearer: string) {
  return serveMcpPost<ApiKeyRow>(post(bearer), {
    authenticate,
    dispatch: async (_body, key) => ({ jsonrpc: "2.0", id: 1, result: { createdBy: key.createdBy, keyId: key.id } }),
  });
}

async function expectRefused(res: Response) {
  expect(res.status).toBe(401);
  expect(res.headers.get("WWW-Authenticate")).toBe("Bearer");
}

describe("suite gateway token on /api/mcp", () => {
  it("accepts a gateway token as a full-scope key of the user it names", async () => {
    const { authenticate } = build();
    const auth = await authenticate(post(await sign()));
    expect(auth).toMatchObject({ id: SUITE_GATEWAY_KEY_ID, createdBy: "usr_alice", scope: "full", revokedAt: null });

    const res = await serve(authenticate, await sign());
    expect(res.status).toBe(200);
    expect((await res.json()).result).toEqual({ createdBy: "usr_alice", keyId: SUITE_GATEWAY_KEY_ID });
  });

  it("labels the actor with the caller's own name, which a document's evidence records", async () => {
    const { authenticate } = build();
    expect(await authenticate(post(await sign({ appUserId: "usr_agent" })))).toMatchObject({
      id: SUITE_GATEWAY_KEY_ID,
      createdBy: "usr_agent",
      label: "Your agent",
    });
    // A user with no name on record still reads as the gateway, never as a blank.
    expect(await authenticate(post(await sign()))).toMatchObject({ label: "Codefox suite gateway" });
  });

  it("refuses a replayed token", async () => {
    const { authenticate } = build();
    const token = await sign();
    expect((await serve(authenticate, token)).status).toBe(200);
    await expectRefused(await serve(authenticate, token));
  });

  it("refuses a sign-in assertion (wrong typ)", async () => {
    const { authenticate } = build();
    await expectRefused(await serve(authenticate, await sign({ typ: "JWT" })));
  });

  it("refuses a token for another product", async () => {
    const { authenticate } = build();
    await expectRefused(await serve(authenticate, await sign({ aud: "fennec" })));
  });

  it("refuses an unknown or missing app_user_id, and a deactivated user", async () => {
    const { authenticate } = build();
    await expectRefused(await serve(authenticate, await sign({ appUserId: "usr_nobody" })));
    await expectRefused(await serve(authenticate, await sign({ appUserId: null })));
    await expectRefused(await serve(authenticate, await sign({ appUserId: "usr_gone" })));
  });

  it("refuses a user Codefox Admin's access feed denies, though the token is valid", async () => {
    const asked: string[] = [];
    const { authenticate } = build({ allowAccess: async (id) => (asked.push(id), false) });
    await expectRefused(await serve(authenticate, await sign()));
    expect(asked).toEqual(["usr_alice"]);
  });

  it("refuses every gateway token when CODEFOX_AUTH_ISSUER is unset", async () => {
    const fetchImpl = vi.fn(jwksFetch);
    const { authenticate } = build({ issuer: () => null, fetchImpl: fetchImpl as unknown as typeof fetch });
    await expectRefused(await serve(authenticate, await sign()));
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses a csk_ API key: it is a REST credential, not an MCP one", async () => {
    const { authenticate } = build();
    await expectRefused(await serve(authenticate, "csk_anything"));
    const noCredential = await serveMcpPost<ApiKeyRow>(
      new Request("https://sign.example.com/api/mcp", { method: "POST", body: "{}" }),
      { authenticate, dispatch: async () => null },
    );
    await expectRefused(noCredential);
  });
});

describe("where the credential comes from", () => {
  const withHeaders = (headers: Record<string, string>) =>
    new Request("https://sign.example.com/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });

  it("a present-but-bad Authorization never falls through to x-api-key", async () => {
    const { authenticate } = build();
    const res = await authenticate(withHeaders({ authorization: "Bearer csk_nope", "x-api-key": await sign() }));
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(401);
  });

  it("accepts a suite gateway token in x-api-key", async () => {
    const { authenticate } = build();
    const auth = await authenticate(withHeaders({ "x-api-key": await sign() }));
    expect(auth).toMatchObject({ id: SUITE_GATEWAY_KEY_ID, createdBy: "usr_alice" });
  });
});
