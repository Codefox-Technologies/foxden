import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createAssertionClient } from "../src/assertions/client";
import { SUITE_READ_TOKEN_TYP, createReaderTokenVerifier } from "../src/auth/reader-token";
import { SUITE_MCP_TOKEN_TYP, createSuiteTokenVerifier } from "../src/mcp/suite-token";

/**
 * The reader-bound token (Library phase 4, `auth/reader-token.ts`), signed here with a local Ed25519 key served as
 * the issuer's JWKS. Each attack is one test: a token for another product, asked for by a product not on the list,
 * used for another operation, living too long, used twice, and each of the suite's three token classes presented
 * where another is expected.
 */

const ISSUER = "https://admin.example.com";
let privateKey: CryptoKey;
let kid: string;
let jwksFetch: typeof fetch;

beforeAll(async () => {
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  privateKey = pair.privateKey as CryptoKey;
  const jwk = await exportJWK(pair.publicKey);
  kid = await calculateJwkThumbprint(jwk);
  const body = JSON.stringify({ keys: [{ ...jwk, kid, alg: "EdDSA", use: "sig" }] });
  jwksFetch = (async () => new Response(body, { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
});

interface Opts {
  typ?: string;
  aud?: string;
  azp?: string | null;
  op?: string | null;
  lifetime?: number;
  jti?: string;
  appUserId?: string | null;
}

async function sign(opts: Opts = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims: Record<string, unknown> = {
    email: "ada@example.com",
    name: "Ada",
    orgId: "org_codefox",
    app_role: "member",
    grants: [{ app: "fennec", role: "member" }, { app: "library", role: "member" }],
  };
  if (opts.appUserId !== null) claims.app_user_id = opts.appUserId ?? "usr_fennec_ada";
  if (opts.azp !== null) claims.azp = opts.azp ?? "library";
  if (opts.op !== null) claims.op = opts.op ?? "may_see";
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid, typ: opts.typ ?? SUITE_READ_TOKEN_TYP })
    .setIssuer(ISSUER)
    .setAudience(opts.aud ?? "fennec")
    .setSubject("idn_ada")
    .setIssuedAt(now)
    .setExpirationTime(now + (opts.lifetime ?? 60))
    .setJti(opts.jti ?? crypto.randomUUID())
    .sign(privateKey);
}

const fennec = () => createReaderTokenVerifier({ issuer: ISSUER, appId: "fennec", fetchImpl: jwksFetch });

describe("a reader-bound token", () => {
  it("is accepted once, for its product and operation, and carries the person and who asked", async () => {
    const verify = fennec();
    const token = await sign();
    const first = await verify(token, { op: "may_see" });
    expect(first.ok).toBe(true);
    expect(first.ok && { app_user_id: first.claims.app_user_id, azp: first.claims.azp, op: first.claims.op, orgId: first.claims.orgId }).toEqual({
      app_user_id: "usr_fennec_ada",
      azp: "library",
      op: "may_see",
      orgId: "org_codefox",
    });
    expect(await verify(token, { op: "may_see" })).toEqual({ ok: false, code: "replayed" });
  });

  it("is refused with the wrong typ", async () => {
    expect(await fennec()(await sign({ typ: "JWT" }), { op: "may_see" })).toEqual({ ok: false, code: "typ_mismatch" });
  });

  it("is refused by any product but the one it was minted for (aud)", async () => {
    const corsac = createReaderTokenVerifier({ issuer: ISSUER, appId: "corsac", fetchImpl: jwksFetch });
    expect(await corsac(await sign({ aud: "fennec" }), { op: "may_see" })).toEqual({ ok: false, code: "aud_mismatch" });
  });

  it("is refused when asked for by a product not on the requesters' list (azp), or by nobody", async () => {
    expect(await fennec()(await sign({ azp: "pampas" }), { op: "may_see" })).toEqual({ ok: false, code: "azp_mismatch" });
    expect(await fennec()(await sign({ azp: null }), { op: "may_see" })).toEqual({ ok: false, code: "azp_mismatch" });
  });

  it("is refused for an operation other than the body's, or one nobody granted", async () => {
    expect(await fennec()(await sign({ op: "may_see" }), { op: "find" })).toEqual({ ok: false, code: "op_mismatch" });
    expect(await fennec()(await sign({ op: "find" }), { op: "may_see" })).toEqual({ ok: false, code: "op_mismatch" });
    expect(await fennec()(await sign({ op: null }), { op: "may_see" })).toEqual({ ok: false, code: "op_mismatch" });
    expect(await fennec()(await sign({ op: "write" }), { op: "write" as never })).toEqual({ ok: false, code: "op_mismatch" });
  });

  it("is refused when it lives longer than 60 seconds", async () => {
    expect(await fennec()(await sign({ lifetime: 61 }), { op: "may_see" })).toEqual({ ok: false, code: "lifetime_too_long" });
  });

  it("is refused without the person's id in the receiving product", async () => {
    expect(await fennec()(await sign({ appUserId: null }), { op: "may_see" })).toEqual({ ok: false, code: "claims_invalid" });
  });

  it("is refused a second time by its jti even when presented as a different string", async () => {
    const verify = fennec();
    const jti = crypto.randomUUID();
    expect((await verify(await sign({ jti }), { op: "may_see" })).ok).toBe(true);
    expect(await verify(await sign({ jti }), { op: "may_see" })).toEqual({ ok: false, code: "replayed" });
  });
});

describe("the suite's three token classes never stand in for each other", () => {
  it("a sign-in assertion is not a reader-bound token", async () => {
    expect(await fennec()(await sign({ typ: "JWT" }), { op: "may_see" })).toEqual({ ok: false, code: "typ_mismatch" });
  });

  it("an MCP gateway token is not a reader-bound token", async () => {
    expect(await fennec()(await sign({ typ: SUITE_MCP_TOKEN_TYP }), { op: "may_see" })).toEqual({ ok: false, code: "typ_mismatch" });
  });

  it("a reader-bound token is not a sign-in assertion", async () => {
    const signIn = createAssertionClient({ issuer: ISSUER, appId: "fennec", fetchImpl: jwksFetch });
    expect(await signIn.verify(await sign())).toEqual({ ok: false, code: "typ_mismatch" });
  });

  it("a reader-bound token is not an MCP gateway token", async () => {
    const mcp = createSuiteTokenVerifier({ issuer: ISSUER, appId: "fennec", fetchImpl: jwksFetch });
    expect(await mcp(await sign())).toEqual({ ok: false, code: "typ_mismatch" });
  });
});
