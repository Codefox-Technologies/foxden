/**
 * The `foxden` gateway as Growth's /api/suite/tools sees it: an issuer whose JWKS a stubbed `fetch` serves, and the
 * 60-second suite token Admin would mint. The token names the person by `app_user_id` only.
 */
import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { SUITE_MCP_TOKEN_TYP } from "@codefox/shared/mcp/suite-token.ts";

export async function suiteIssuer(issuer: string) {
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const jwk = await exportJWK(pair.publicKey);
  const kid = await calculateJwkThumbprint(jwk);
  const jwks = { keys: [{ ...jwk, kid, alg: "EdDSA", use: "sig" }] };
  return {
    jwksUrl: `${issuer}/.well-known/jwks.json`,
    jwks,
    async sign(appUserId: string | null, opts: { typ?: string; aud?: string } = {}): Promise<string> {
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({ email: "gateway@growth.test", name: "Gateway caller", orgId: "org_growth_test", app_user_id: appUserId, app_role: "member", grants: [] })
        .setProtectedHeader({ alg: "EdDSA", kid, typ: opts.typ ?? SUITE_MCP_TOKEN_TYP })
        .setIssuer(issuer)
        .setAudience(opts.aud ?? "growth")
        .setSubject(`idn_${appUserId ?? "nobody"}`)
        .setIssuedAt(now)
        .setExpirationTime(now + 30)
        .setJti(crypto.randomUUID())
        .sign(pair.privateKey);
    },
  };
}

export function mcpRequest(body: unknown, bearer?: string): Request {
  return new Request("http://localhost:3000/api/suite/tools", {
    method: "POST",
    headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify(body),
  });
}
