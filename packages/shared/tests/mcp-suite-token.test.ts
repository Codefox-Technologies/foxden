import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createAssertionClient } from "../src/assertions/client";
import {
  LEGACY_SUITE_GATEWAY_KEY_REFS,
  SUITE_GATEWAY_KEY_REF,
  SUITE_MCP_TOKEN_TYP,
  createSuiteAuth,
  createSuiteTokenVerifier,
  isSuiteGatewayKeyRef,
  keyRefSpellings,
  looksLikeSuiteToken,
  normaliseSuiteIssuer,
} from "../src/mcp/suite-token";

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
  jwksFetch = (async () =>
    new Response(body, { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
});

async function sign(opts: { typ: string; aud?: string; lifetime?: number; jti?: string; appUserId?: string | null }) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    email: "mo@example.com",
    name: "Mo",
    orgId: "org_codefox",
    app_user_id: opts.appUserId === undefined ? "usr_1" : opts.appUserId,
    app_role: "admin",
    grants: [{ app: "pulse", role: "admin" }],
  })
    .setProtectedHeader({ alg: "EdDSA", kid, typ: opts.typ })
    .setIssuer(ISSUER)
    .setAudience(opts.aud ?? "pulse")
    .setSubject("idn_1")
    .setIssuedAt(now)
    .setExpirationTime(now + (opts.lifetime ?? 30))
    .setJti(opts.jti ?? crypto.randomUUID())
    .sign(privateKey);
}

describe("suite MCP token", () => {
  it("accepts a gateway token once, for its own audience only", async () => {
    const verify = createSuiteTokenVerifier({ issuer: ISSUER, appId: "pulse", fetchImpl: jwksFetch });
    const token = await sign({ typ: SUITE_MCP_TOKEN_TYP });
    expect(looksLikeSuiteToken(token)).toBe(true);
    const first = await verify(token);
    expect(first.ok && first.claims.app_user_id).toBe("usr_1");
    expect(await verify(token)).toEqual({ ok: false, code: "replayed" });

    const other = await sign({ typ: SUITE_MCP_TOKEN_TYP, aud: "corsac" });
    expect((await verify(other)).ok).toBe(false);
  });

  it("mints the renamed typ and still verifies the pre-rename one", async () => {
    // The gateway was renamed; the minter emits `foxden-mcp+jwt`
    // from that ship run, and a token minted the moment before lives 60 s.
    expect(SUITE_MCP_TOKEN_TYP).toBe("foxden-mcp+jwt");
    const verify = createSuiteTokenVerifier({ issuer: ISSUER, appId: "pulse", fetchImpl: jwksFetch });
    expect((await verify(await sign({ typ: "codefox-mcp+jwt" }))).ok).toBe(true);
  });

  it("refuses a sign-in assertion as an MCP credential", async () => {
    const verify = createSuiteTokenVerifier({ issuer: ISSUER, appId: "pulse", fetchImpl: jwksFetch });
    expect(await verify(await sign({ typ: "JWT" }))).toEqual({ ok: false, code: "typ_mismatch" });
  });

  it("refuses a gateway token as a sign-in assertion", async () => {
    const signIn = createAssertionClient({ issuer: ISSUER, appId: "pulse", fetchImpl: jwksFetch });
    const result = await signIn.verify(await sign({ typ: SUITE_MCP_TOKEN_TYP }));
    expect(result).toEqual({ ok: false, code: "typ_mismatch" });
  });

  it("refuses a token that lives longer than 60 seconds", async () => {
    const verify = createSuiteTokenVerifier({ issuer: ISSUER, appId: "pulse", fetchImpl: jwksFetch });
    const result = await verify(await sign({ typ: SUITE_MCP_TOKEN_TYP, lifetime: 90 }));
    expect(result).toEqual({ ok: false, code: "lifetime_too_long" });
  });

  it("tells a product key from a JWS", () => {
    expect(looksLikeSuiteToken("pmk_LreK7WMa9ZxQmGjOAfon9TXe0BFfndzUQmB")).toBe(false);
    expect(looksLikeSuiteToken("mcpat_abc")).toBe(false);
  });
});

describe("createSuiteAuth", () => {
  const suite = (issuer: () => string | null | undefined = () => ISSUER) =>
    createSuiteAuth({ appId: "pulse", issuer, fetchImpl: jwksFetch });

  it("hands back the token's app_user_id, once", async () => {
    const auth = suite();
    const token = await sign({ typ: SUITE_MCP_TOKEN_TYP });
    const first = await auth.authenticate(token);
    expect(first.ok && first.appUserId).toBe("usr_1");
    expect(await auth.authenticate(token)).toEqual({ ok: false, code: "replayed" });
  });

  it("keeps one verifier per issuer, so a replay is caught across requests", async () => {
    const auth = suite();
    expect(auth.verifier()).toBe(auth.verifier());
    expect(auth.verifier(`${ISSUER}/`)).toBe(auth.verifier(` ${ISSUER} `));
    const token = await sign({ typ: SUITE_MCP_TOKEN_TYP });
    expect((await auth.authenticate(token, auth.verifier())).ok).toBe(true);
    expect(await auth.authenticate(token, auth.verifier())).toEqual({ ok: false, code: "replayed" });
  });

  it("is off without an issuer: a JWS-shaped bearer is refused outright", async () => {
    for (const issuer of [null, undefined, "", "   "]) {
      const auth = suite(() => issuer);
      expect(auth.verifier()).toBeNull();
      expect(await auth.authenticate(await sign({ typ: SUITE_MCP_TOKEN_TYP }))).toEqual({ ok: false, code: "no_issuer" });
    }
    expect(await suite().authenticate(await sign({ typ: SUITE_MCP_TOKEN_TYP }), null)).toEqual({ ok: false, code: "no_issuer" });
  });

  it("refuses a token naming nobody, so a product can never fall back to the email", async () => {
    const result = await suite().authenticate(await sign({ typ: SUITE_MCP_TOKEN_TYP, appUserId: null }));
    expect(result).toEqual({ ok: false, code: "no_app_user_id" });
  });

  it("refuses another product's token and a sign-in assertion", async () => {
    const auth = suite();
    expect((await auth.authenticate(await sign({ typ: SUITE_MCP_TOKEN_TYP, aud: "corsac" }))).ok).toBe(false);
    expect(await auth.authenticate(await sign({ typ: "JWT" }))).toEqual({ ok: false, code: "typ_mismatch" });
  });

  it("normalises the issuer the way the sign-in client does", () => {
    expect(normaliseSuiteIssuer(" https://a.example/// ")).toBe("https://a.example");
    expect(normaliseSuiteIssuer("  ")).toBeNull();
  });
});

describe("the gateway's keyRef", () => {
  it("is one constant, and the old spellings still mean the gateway", () => {
    expect(SUITE_GATEWAY_KEY_REF).toBe("foxden_gateway");
    expect(LEGACY_SUITE_GATEWAY_KEY_REFS).toEqual(["suite-gateway", "codefox_gateway"]);
    expect(isSuiteGatewayKeyRef("foxden_gateway")).toBe(true);
    expect(isSuiteGatewayKeyRef("codefox_gateway")).toBe(true);
    expect(isSuiteGatewayKeyRef("suite-gateway")).toBe(true);
    expect(keyRefSpellings("suite-gateway")).toEqual(["foxden_gateway", "suite-gateway", "codefox_gateway"]);
    expect(keyRefSpellings("codefox_gateway")).toEqual(["foxden_gateway", "suite-gateway", "codefox_gateway"]);
  });

  it("never widens an ordinary key, so parking one key cannot park the gateway or another key", () => {
    expect(isSuiteGatewayKeyRef("csk_suite-gateway")).toBe(false);
    expect(isSuiteGatewayKeyRef("CODEFOX_GATEWAY")).toBe(false);
    expect(keyRefSpellings("csk_1")).toEqual(["csk_1"]);
  });
});
