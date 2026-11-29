import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The suite MCP gateway's per-call token at Pampas' /api/mcp, against a real
 * Postgres: who it resolves to, what it may do, and every refusal answering
 * the ordinary 401 challenge. Signed with a throwaway Ed25519 key whose JWKS
 * is served by an injected fetch.
 */

const ISSUER = "https://auth.suite.test";
process.env.CODEFOX_AUTH_ISSUER = `${ISSUER}/`;

const pair = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
const jwk = await exportJWK(pair.publicKey);
const kid = await calculateJwkThumbprint(jwk);
const jwksBody = JSON.stringify({ keys: [{ ...jwk, kid, alg: "EdDSA", use: "sig" }] });
const jwksFetch = (async () =>
  new Response(jwksBody, { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
// The route's process verifier captures `fetch` when it is built, on the first call.
vi.stubGlobal("fetch", jwksFetch);

const { eq } = await import("drizzle-orm");
const { SUITE_MCP_TOKEN_TYP, createSuiteTokenVerifier } = await import("@codefox/shared/mcp/suite-token.ts");
const { POST } = await import("@/app/api/mcp/route");
const { createApiKey } = await import("@/lib/api/keys");
const { db } = await import("@/lib/db/client");
const { mcpDisabledIdentities, mcpDisabledKeys, users } = await import("@/lib/db/schema");
const { resetDb } = await import("@/lib/test/db");
const { suiteTokenVerifier, validateSuiteToken } = await import("./suite-auth");

const ADMIN = "usr_suite_admin";
const MEMBER = "usr_suite_member";
const AGENT = "usr_suite_agent";

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  await resetDb();
  // resetDb leaves the rail's directive tables alone.
  await db.delete(mcpDisabledKeys);
  await db.delete(mcpDisabledIdentities);
  await db.insert(users).values([
    { id: ADMIN, email: "admin@suite.test", name: "Admin", role: "admin" },
    { id: MEMBER, email: "member@suite.test", name: "Member", role: "member" },
  ]);
});

async function sign(opts: { typ?: string; aud?: string; appUserId?: string | null; email?: string } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    // Another account's email on purpose: identity is app_user_id only.
    email: opts.email ?? "member@suite.test",
    name: "Gateway caller",
    orgId: "org_console",
    app_user_id: opts.appUserId === undefined ? ADMIN : opts.appUserId,
    app_role: "admin",
    grants: [{ app: "pampas", role: "admin" }],
  })
    .setProtectedHeader({ alg: "EdDSA", kid, typ: opts.typ ?? SUITE_MCP_TOKEN_TYP })
    .setIssuer(ISSUER)
    .setAudience(opts.aud ?? "pampas")
    .setSubject("idn_1")
    .setIssuedAt(now)
    .setExpirationTime(now + 30)
    .setJti(crypto.randomUUID())
    .sign(pair.privateKey);
}

const verifier = () => createSuiteTokenVerifier({ issuer: ISSUER, appId: "pampas", fetchImpl: jwksFetch });

describe("validateSuiteToken", () => {
  it("accepts a manager's token as that admin, with a readwrite key's scope", async () => {
    const key = await validateSuiteToken(await sign(), verifier());
    expect(key).toMatchObject({
      id: "foxden_gateway",
      createdBy: ADMIN,
      scope: "readwrite",
      label: "Codefox MCP gateway (admin@suite.test)",
      revokedAt: null,
    });
  });

  it("accepts a member as that member: the gateway is no longer managers only", async () => {
    const key = await validateSuiteToken(await sign({ appUserId: MEMBER }), verifier());
    expect(key).toMatchObject({ id: "foxden_gateway", createdBy: MEMBER, scope: "readwrite" });
  });

  it("accepts an agent as that agent, a member by construction, and never by its email", async () => {
    await db
      .insert(users)
      .values({ id: AGENT, email: "fox@agents.suite.test", name: "Fox", role: "member", kind: "agent" });
    const verify = verifier();
    expect(await validateSuiteToken(await sign({ appUserId: AGENT }), verify)).toMatchObject({ createdBy: AGENT });
    // An email of the agent with the id of nobody: refused, never falling back.
    expect(
      await validateSuiteToken(await sign({ appUserId: "usr_nobody", email: "fox@agents.suite.test" }), verify),
    ).toBeNull();
  });

  it("refuses a sign-in assertion (wrong typ)", async () => {
    expect(await validateSuiteToken(await sign({ typ: "JWT" }), verifier())).toBeNull();
  });

  it("refuses a token minted for another product", async () => {
    expect(await validateSuiteToken(await sign({ aud: "corsac" }), verifier())).toBeNull();
  });

  it("refuses a replay", async () => {
    const verify = verifier();
    const token = await sign();
    expect(await validateSuiteToken(token, verify)).not.toBeNull();
    expect(await validateSuiteToken(token, verify)).toBeNull();
  });

  it("refuses an unknown or null app_user_id, never falling back to the email", async () => {
    const verify = verifier();
    expect(await validateSuiteToken(await sign({ appUserId: "usr_nobody", email: "admin@suite.test" }), verify)).toBeNull();
    expect(await validateSuiteToken(await sign({ appUserId: null, email: "admin@suite.test" }), verify)).toBeNull();
  });

  it("refuses a removed user", async () => {
    const token = await sign();
    await db.delete(users).where(eq(users.id, ADMIN));
    expect(await validateSuiteToken(token, verifier())).toBeNull();
  });

  it("has no verifier, and refuses everything, when the issuer is unset", async () => {
    expect(suiteTokenVerifier({ CODEFOX_AUTH_ISSUER: undefined })).toBeNull();
    expect(await validateSuiteToken(await sign(), null)).toBeNull();
  });

  it("keeps one verifier per issuer", () => {
    expect(suiteTokenVerifier({ CODEFOX_AUTH_ISSUER: `${ISSUER}/` })).toBe(
      suiteTokenVerifier({ CODEFOX_AUTH_ISSUER: ISSUER }),
    );
  });
});

describe("POST /api/mcp with a gateway token", () => {
  const rpc = (token: string | null, body: object) =>
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }),
    });
  const whoami = { method: "tools/call", params: { name: "whoami", arguments: {} } };

  function expect401(res: Response) {
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    // A bare challenge: nobody connects here directly, so there is no sign-in to discover.
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
  }

  it("acts as the manager it names", async () => {
    const res = await POST(rpc(await sign(), whoami));
    expect(res.status).toBe(200);
    expect(res.headers.get("ratelimit-limit")).toBe("120");
    const body = (await res.json()) as { result: { content: { text: string }[] } };
    const who = JSON.parse(body.result.content[0].text) as {
      key: { id: string; label: string; userId: string };
    };
    expect(who.key).toMatchObject({ id: "foxden_gateway", userId: ADMIN });
    expect(who.key.label).toContain("admin@suite.test");
  });

  it("is parked by a console key.disable on foxden_gateway", async () => {
    await db.insert(mcpDisabledKeys).values({ keyRef: "foxden_gateway", reason: "test", appliedAt: new Date() });
    const parked = (await (await POST(rpc(await sign(), whoami))).json()) as { result: { isError?: boolean } };
    expect(parked.result.isError).toBe(true);
  });

  it("names the user as the rail's identity: an identity.disable on the manager parks the gateway too", async () => {
    await db.insert(mcpDisabledIdentities).values({ identityRef: ADMIN, reason: "test", appliedAt: new Date() });
    const parked = (await (await POST(rpc(await sign(), whoami))).json()) as { result: { isError?: boolean } };
    expect(parked.result.isError).toBe(true);
  });

  it("lets a member and an agent in, and keeps the managers only tools managers only for them", async () => {
    await db
      .insert(users)
      .values({ id: AGENT, email: "fox@agents.suite.test", name: "Fox", role: "member", kind: "agent" });
    const listKeys = { method: "tools/call", params: { name: "list_api_keys", arguments: {} } };
    for (const appUserId of [MEMBER, AGENT]) {
      expect((await POST(rpc(await sign({ appUserId }), whoami))).status).toBe(200);
      const refused = (await (await POST(rpc(await sign({ appUserId }), listKeys))).json()) as {
        result: { isError?: boolean; content: { text: string }[] };
      };
      expect(refused.result.isError).toBe(true);
      expect(refused.result.content[0].text).toContain("admin_required");
    }
    const allowed = (await (await POST(rpc(await sign(), listKeys))).json()) as { result: { isError?: boolean } };
    expect(allowed.result.isError).not.toBe(true);
  });

  it("answers wrong typ, wrong aud, a replay and an unknown user with the same 401", async () => {
    expect401(await POST(rpc(await sign({ typ: "JWT" }), whoami)));
    expect401(await POST(rpc(await sign({ aud: "corsac" }), whoami)));
    expect401(await POST(rpc(await sign({ appUserId: "usr_nobody" }), whoami)));
    const once = await sign();
    expect((await POST(rpc(once, whoami))).status).toBe(200);
    expect401(await POST(rpc(once, whoami)));
  });

  it("refuses a live pfk_ key (a REST key, not an MCP credential) and no credential at all", async () => {
    const { key } = await createApiKey(db, { label: "plain", createdBy: ADMIN, scope: "readwrite" });
    expect401(await POST(rpc(key, whoami)));
    expect401(await POST(rpc(null, whoami)));
  });

  it("refuses a gateway token outright on a box with no issuer", async () => {
    const saved = process.env.CODEFOX_AUTH_ISSUER;
    delete process.env.CODEFOX_AUTH_ISSUER;
    vi.resetModules();
    try {
      const fresh = await import("@/app/api/mcp/route");
      expect401(await fresh.POST(rpc(await sign(), whoami)));
    } finally {
      process.env.CODEFOX_AUTH_ISSUER = saved;
      vi.resetModules();
    }
  });
});
