import { generateKeyPairSync } from "node:crypto";
import { calculateJwkThumbprint } from "jose";
import { describe, expect, it, vi } from "vitest";
import { createAssertionClient } from "@codefox/shared/assertions/client.ts";
import { SUITE_MCP_TOKEN_TYP, createSuiteTokenVerifier } from "@codefox/shared/mcp/suite-token.ts";

vi.mock("@/db/client", () => ({ db: {} }));

const { signClaims } = await import("@/modules/oidc/issuance");
const { suiteTokenClaims } = await import("./token");

/**
 * The per-call token, signed the way the gateway signs it — the assertion
 * signer, an Ed25519 key, `typ: foxden-mcp+jwt` — and verified the way a
 * product verifies it: `createSuiteTokenVerifier` over a JWKS. The key here is
 * local; in production it is the active key behind `/.well-known/jwks.json`.
 */

const ISSUER = "https://admin.example.com";

async function keyring() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" }) as Record<string, unknown>;
  const kid = await calculateJwkThumbprint(jwk as never, "sha256");
  const body = JSON.stringify({ keys: [{ ...jwk, kid, alg: "EdDSA", use: "sig" }] });
  const fetchImpl = (async () =>
    new Response(body, { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
  return { key: { kid, privateKey }, fetchImpl };
}

const claimsFor = (app: "fennec" | "pulse", now = new Date()) =>
  suiteTokenClaims({
    identityId: "idn_mo",
    app,
    now,
    floor: { role: "admin", email: "ty@codefox.ai", name: "Ty", orgId: "org_codefox" },
    appUserId: "usr_42",
    grants: [
      { app: "fennec", role: "admin" },
      { app: "recall", role: "member" },
    ],
  });

describe("the suite MCP token", () => {
  it("verifies at its product with the sign-in assertion's claims, and only once", async () => {
    const { key, fetchImpl } = await keyring();
    const token = await signClaims(key, ISSUER, claimsFor("fennec"), SUITE_MCP_TOKEN_TYP);
    const verify = createSuiteTokenVerifier({ issuer: ISSUER, appId: "fennec", fetchImpl });

    const result = await verify(token);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.claims).toMatchObject({
      iss: ISSUER,
      aud: "fennec",
      sub: "idn_mo",
      email: "ty@codefox.ai",
      name: "Ty",
      orgId: "org_codefox",
      app_user_id: "usr_42",
      app_role: "admin",
      grants: [
        { app: "fennec", role: "admin" },
        { app: "recall", role: "member" },
      ],
    });
    expect(result.claims.exp - result.claims.iat).toBe(60);
    expect(await verify(token)).toEqual({ ok: false, code: "replayed" });
  });

  it("carries a fresh jti every time", () => {
    const now = new Date();
    expect(claimsFor("fennec", now).jti).not.toBe(claimsFor("fennec", now).jti);
    expect(claimsFor("fennec", now).jti).toMatch(/^smt_/);
  });

  it("is refused by another product (audience) and as a sign-in assertion (typ)", async () => {
    const { key, fetchImpl } = await keyring();
    const token = await signClaims(key, ISSUER, claimsFor("fennec"), SUITE_MCP_TOKEN_TYP);
    const pulse = createSuiteTokenVerifier({ issuer: ISSUER, appId: "pulse", fetchImpl });
    expect(await pulse(token)).toEqual({ ok: false, code: "aud_mismatch" });
    const signIn = createAssertionClient({ issuer: ISSUER, appId: "fennec", fetchImpl });
    expect(await signIn.verify(token)).toEqual({ ok: false, code: "typ_mismatch" });
  });

  it("the default typ is still the sign-in assertion's, which the MCP verifier refuses", async () => {
    const { key, fetchImpl } = await keyring();
    const assertion = await signClaims(key, ISSUER, claimsFor("fennec"));
    const verify = createSuiteTokenVerifier({ issuer: ISSUER, appId: "fennec", fetchImpl });
    expect(await verify(assertion)).toEqual({ ok: false, code: "typ_mismatch" });
  });
});
