import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { SUITE_MCP_TOKEN_TYP } from "@codefox/shared/mcp/suite-token.ts";

/**
 * The `codefox` gateway's per-call token, for tests and the evaluation that drive /api/mcp (lib/mcp/auth.ts): since
 * it is the only credential the route accepts. `trustTestIssuer` makes Library trust a throwaway issuer
 * (`CODEFOX_AUTH_ISSUER`, and its JWKS answered through `globalThis.fetch`; every other fetch goes through untouched),
 * and answers a signer: each call is a fresh token for one user, as the gateway signs one per call (a token is single
 * use). Call it before anything reads the environment (env() parses once) or imports the route.
 */

export const TEST_SUITE_ISSUER = "https://auth.suite.test";

export type SuiteTokenSigner = (appUserId: string) => Promise<string>;

export async function trustTestIssuer(): Promise<SuiteTokenSigner> {
  process.env.CODEFOX_AUTH_ISSUER = `${TEST_SUITE_ISSUER}/`;
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const jwk = await exportJWK(pair.publicKey);
  const kid = await calculateJwkThumbprint(jwk);
  const jwks = JSON.stringify({ keys: [{ ...jwk, kid, alg: "EdDSA", use: "sig" }] });
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(TEST_SUITE_ISSUER)) return new Response(jwks, { status: 200, headers: { "content-type": "application/json" } });
    return real(input, init);
  }) as typeof fetch;
  return async (appUserId) => {
    const now = Math.floor(Date.now() / 1000);
    // An address on purpose unrelated to the user: the identity is app_user_id alone.
    return new SignJWT({ email: "gateway@suite.test", name: "Gateway caller", orgId: "org_console", app_user_id: appUserId, app_role: "member", grants: [{ app: "library", role: "member" }] })
      .setProtectedHeader({ alg: "EdDSA", kid, typ: SUITE_MCP_TOKEN_TYP })
      .setIssuer(TEST_SUITE_ISSUER)
      .setAudience("library")
      .setSubject(`idn_${appUserId}`)
      .setIssuedAt(now)
      .setExpirationTime(now + 30)
      .setJti(crypto.randomUUID())
      .sign(pair.privateKey);
  };
}
