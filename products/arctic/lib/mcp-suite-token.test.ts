import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "../tests/pg";

vi.mock("server-only", () => ({}));

const testDb = await createTestDatabase();

const { applySchema, getDb } = await import("./db");
const { SUITE_MCP_TOKEN_TYP, createSuiteTokenVerifier } = await import(
  "@codefox/shared/mcp/suite-token.ts"
);
const { SUITE_GATEWAY_TOKEN_ID, suiteTokenVerifier, validateSuiteToken } = await import(
  "./mcp-suite-token"
);

await applySchema();

const ISSUER = "https://auth.suite.test";
const ORG = "org_suite";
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

  const db = getDb()!;
  await db`insert into organizations (id, domain, name) values (${ORG}, 'suite.test', 'Suite') on conflict do nothing`;
  await db`
    insert into users (id, email, name, org_id, role) values
      ('usr_admin', 'admin@suite.test', 'Admin', ${ORG}, 'admin'),
      ('usr_off', 'off@suite.test', 'Off', ${ORG}, 'member')`;
  await db`update users set deactivated_at = '2026-09-01T00:00:00.000Z' where id = 'usr_off'`;
});

afterAll(() => testDb.drop());

async function sign(opts: { typ?: string; appUserId?: string | null; email?: string } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    // The email of a DIFFERENT account on purpose: identity is app_user_id only.
    email: opts.email ?? "off@suite.test",
    name: "Gateway caller",
    orgId: "org_console",
    app_user_id: opts.appUserId === undefined ? "usr_admin" : opts.appUserId,
    app_role: "member",
    grants: [{ app: "recall", role: "member" }],
  })
    .setProtectedHeader({ alg: "EdDSA", kid, typ: opts.typ ?? SUITE_MCP_TOKEN_TYP })
    .setIssuer(ISSUER)
    .setAudience("recall")
    .setSubject("idn_1")
    .setIssuedAt(now)
    .setExpirationTime(now + 30)
    .setJti(crypto.randomUUID())
    .sign(privateKey);
}

const verifier = () => createSuiteTokenVerifier({ issuer: ISSUER, appId: "recall", fetchImpl: jwksFetch });

describe("validateSuiteToken", () => {
  it("accepts a gateway token as the linked user, with that user's live authority", async () => {
    const ctx = await validateSuiteToken(await sign(), verifier());
    expect(ctx).toEqual({
      userId: "usr_admin",
      orgId: ORG,
      email: "admin@suite.test",
      role: "admin",
      clientName: "Codefox MCP gateway",
      tokenId: SUITE_GATEWAY_TOKEN_ID,
    });
  });

  it("refuses a sign-in assertion (wrong typ)", async () => {
    expect(await validateSuiteToken(await sign({ typ: "JWT" }), verifier())).toBeNull();
  });

  it("refuses a replayed token", async () => {
    const verify = verifier();
    const token = await sign();
    expect(await validateSuiteToken(token, verify)).not.toBeNull();
    expect(await validateSuiteToken(token, verify)).toBeNull();
  });

  it("refuses an unknown or missing app_user_id, never falling back to the email", async () => {
    const verify = verifier();
    expect(await validateSuiteToken(await sign({ appUserId: "usr_nobody", email: "admin@suite.test" }), verify)).toBeNull();
    expect(await validateSuiteToken(await sign({ appUserId: null, email: "admin@suite.test" }), verify)).toBeNull();
  });

  it("refuses a deactivated account", async () => {
    expect(await validateSuiteToken(await sign({ appUserId: "usr_off" }), verifier())).toBeNull();
  });

  it("refuses everything when the issuer is unset", async () => {
    expect(suiteTokenVerifier({})).toBeNull();
    expect(suiteTokenVerifier({ CODEFOX_AUTH_ISSUER: "  " })).toBeNull();
    expect(await validateSuiteToken(await sign(), null)).toBeNull();
  });

  it("keeps one verifier per issuer", () => {
    const env = { CODEFOX_AUTH_ISSUER: `${ISSUER}/` };
    expect(suiteTokenVerifier(env)).toBe(suiteTokenVerifier({ CODEFOX_AUTH_ISSUER: ISSUER }));
  });
});

describe("POST /api/mcp", () => {
  const previousIssuer = process.env.CODEFOX_AUTH_ISSUER;
  const previousAppUrl = process.env.APP_URL;

  afterEach(() => {
    vi.unstubAllGlobals();
    if (previousIssuer === undefined) delete process.env.CODEFOX_AUTH_ISSUER;
    else process.env.CODEFOX_AUTH_ISSUER = previousIssuer;
    if (previousAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = previousAppUrl;
  });

  const post = async (token: string | null) => {
    const { POST } = await import("@/app/api/mcp/route");
    return POST(
      new Request("http://localhost:3000/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      })
    );
  };

  // A bare challenge: there is no OAuth server to discover any more.
  const challenge = "Bearer";

  it("answers a gateway token when the issuer is configured", async () => {
    // Fresh issuer string, so the process verifier is built under the stubbed fetch.
    process.env.CODEFOX_AUTH_ISSUER = `${ISSUER}/`;
    vi.stubGlobal("fetch", jwksFetch);
    suiteTokenVerifier({ CODEFOX_AUTH_ISSUER: "https://reset.suite.test" });
    const res = await post(await sign());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
  });

  it("answers the normal 401 challenge for a gateway token when the issuer is unset", async () => {
    delete process.env.CODEFOX_AUTH_ISSUER;
    process.env.APP_URL = "https://arctic.suite.test";
    const res = await post(await sign());
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(challenge);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it("answers the same challenge with no bearer at all", async () => {
    process.env.APP_URL = "https://arctic.suite.test";
    const res = await post(null);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(challenge);
  });

  it("refuses a bearer that is not a gateway token, issuer set or not", async () => {
    process.env.CODEFOX_AUTH_ISSUER = ISSUER;
    expect((await post("rcl_at_retired-oauth-grant")).status).toBe(401);
    delete process.env.CODEFOX_AUTH_ISSUER;
    expect((await post("rcl_at_retired-oauth-grant")).status).toBe(401);
  });
});
