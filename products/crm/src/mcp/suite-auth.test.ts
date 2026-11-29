import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { SUITE_MCP_TOKEN_TYP } from "@codefox/shared/mcp/suite-token.ts";
import { SUITE_GATEWAY_KEY_ID, createSuiteAwareAuthenticate, type SuiteAuthOptions } from "./suite-auth";

const ISSUER = "https://admin.example.com";
const USERS = {
  usr_alice: { id: "usr_alice", role: "member", disabledAt: null },
  usr_gone: { id: "usr_gone", role: "admin", disabledAt: new Date("2026-09-01") },
  usr_nogrant: { id: "usr_nogrant", role: "member", disabledAt: null },
  // The company's agent: provisioned by Admin, never signed in, always a member.
  usr_agent: { id: "usr_agent", role: "member", disabledAt: null, kind: "agent" },
} as const;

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
    grants: [{ app: "fennec", role: "member" }],
  };
  if (opts.appUserId !== null) claims.app_user_id = opts.appUserId ?? "usr_alice";
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid, typ: opts.typ ?? SUITE_MCP_TOKEN_TYP })
    .setIssuer(ISSUER)
    .setAudience(opts.aud ?? "fennec")
    .setSubject("idn_alice")
    .setIssuedAt(now)
    .setExpirationTime(now + 30)
    .setJti(crypto.randomUUID())
    .sign(privateKey);
}

function build(overrides: Partial<SuiteAuthOptions> = {}) {
  const authenticate = createSuiteAwareAuthenticate({
    issuer: () => ISSUER,
    findUser: async (id) => USERS[id as keyof typeof USERS] ?? null,
    allowAccess: async (id) => id !== "usr_nogrant",
    fetchImpl: jwksFetch,
    ...overrides,
  });
  return { authenticate };
}

describe("suite gateway token on /mcp", () => {
  it("accepts a gateway token as the user it names, with the key's authority", async () => {
    const { authenticate } = build();
    expect(await authenticate(await sign())).toEqual({
      userId: "usr_alice",
      role: "member",
      keyId: SUITE_GATEWAY_KEY_ID,
    });
  });

  it("accepts the agent's gateway token exactly as a person's, with member authority", async () => {
    // Resolution stays by app_user_id: the agent is a user row like any other,
    // so nothing here knows or asks what kind of principal it is.
    const { authenticate } = build();
    expect(await authenticate(await sign({ appUserId: "usr_agent" }))).toEqual({
      userId: "usr_agent",
      role: "member",
      keyId: SUITE_GATEWAY_KEY_ID,
    });
  });

  it("refuses a replayed token", async () => {
    const { authenticate } = build();
    const token = await sign();
    expect(await authenticate(token)).not.toBeNull();
    expect(await authenticate(token)).toBeNull();
  });

  it("refuses a sign-in assertion (wrong typ)", async () => {
    const { authenticate } = build();
    expect(await authenticate(await sign({ typ: "JWT" }))).toBeNull();
  });

  it("refuses a token for another product", async () => {
    const { authenticate } = build();
    expect(await authenticate(await sign({ aud: "corsac" }))).toBeNull();
  });

  it("refuses an unknown or missing app_user_id, never matching by email", async () => {
    const { authenticate } = build();
    expect(await authenticate(await sign({ appUserId: "usr_nobody" }))).toBeNull();
    expect(await authenticate(await sign({ appUserId: null }))).toBeNull();
  });

  it("refuses a disabled user and a user Codefox Auth denies", async () => {
    const { authenticate } = build();
    expect(await authenticate(await sign({ appUserId: "usr_gone" }))).toBeNull();
    expect(await authenticate(await sign({ appUserId: "usr_nogrant" }))).toBeNull();
  });

  it("refuses every gateway token when CODEFOX_AUTH_ISSUER is unset", async () => {
    const fetchImpl = vi.fn(jwksFetch);
    const { authenticate } = build({ issuer: () => null, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(await authenticate(await sign())).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses an fmk_ key or any other bearer that is not a gateway token", async () => {
    const { authenticate } = build();
    expect(await authenticate("fmk_valid")).toBeNull();
    expect(await authenticate("mcp_oauth_access_token")).toBeNull();
  });
});
