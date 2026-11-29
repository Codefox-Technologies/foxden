/**
 * Suite sign-out: the product's check of a logout token (Back-Channel Logout 1.0 section 2.6, amendment S3
 * of the assertion contract), and the sign-in verifier's `sid`.
 *
 * A logout token deletes sessions, so a forged one is a way to sign a person out of a product, and a
 * confusion between it and a sign-in assertion would be far worse: a way to sign in. Every token here is
 * forged by hand with `node:crypto`, as the assertion suite's are, and each `it` names what it closes.
 */

import { generateKeyPairSync, sign as cryptoSign, type KeyObject } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { calculateJwkThumbprint, type JWK } from "jose";
import {
  BACKCHANNEL_LOGOUT_EVENT,
  LOGOUT_TOKEN_MAX_LIFETIME_SECONDS,
  createAssertionClient,
  createLogoutTokenVerifier,
} from "../src/assertions/index.ts";

const ISSUER = "https://admin.example.com";
const APP = "corsac" as const;
const NOW = new Date("2026-11-13T12:00:00.000Z");
const NOW_SEC = Math.floor(NOW.getTime() / 1000);
const b64u = (value: string) => Buffer.from(value, "utf8").toString("base64url");

const active = generateKeyPairSync("ed25519");
const stranger = generateKeyPairSync("ed25519");
let KID = "";

const fetchImpl = (async (input: RequestInfo | URL) => {
  if (String(input).endsWith("/.well-known/jwks.json")) {
    const jwk = active.publicKey.export({ format: "jwk" }) as JWK;
    return new Response(JSON.stringify({ keys: [{ ...jwk, kid: KID, use: "sig", alg: "EdDSA" }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  throw new Error(`unexpected fetch: ${String(input)}`);
}) as typeof fetch;

beforeAll(async () => {
  KID = await calculateJwkThumbprint(active.publicKey.export({ format: "jwk" }) as JWK, "sha256");
});

function forge(header: Record<string, unknown>, payload: Record<string, unknown>, key: KeyObject = active.privateKey) {
  const head = b64u(JSON.stringify(header));
  const body = b64u(JSON.stringify(payload));
  const sig = cryptoSign(null, Buffer.from(`${head}.${body}`, "ascii"), key).toString("base64url");
  return `${head}.${body}.${sig}`;
}

function logoutClaims(over: Record<string, unknown> = {}): Record<string, unknown> {
  const base: Record<string, unknown> = {
    iss: ISSUER,
    aud: APP,
    sub: "idn_alice",
    iat: NOW_SEC,
    exp: NOW_SEC + LOGOUT_TOKEN_MAX_LIFETIME_SECONDS,
    jti: "lgt_01",
    sid: "sid_browser_one",
    events: { [BACKCHANNEL_LOGOUT_EVENT]: {} },
  };
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) delete base[k];
    else base[k] = v;
  }
  return base;
}

const header = (typ = "logout+jwt") => ({ alg: "EdDSA", kid: KID, typ });
const verify = createLogoutTokenVerifier({ issuer: ISSUER, appId: APP, fetchImpl, clock: () => NOW });

describe("a logout token", () => {
  it("names the session it ends, and its single-use key", async () => {
    const result = await verify(forge(header(), logoutClaims()));
    expect(result).toEqual({ ok: true, sid: "sid_browser_one", jti: "lgt_01", sub: "idn_alice", exp: NOW_SEC + 120 });
  });

  it("refuses a sign-in assertion posted as a logout (typ confusion)", async () => {
    expect(await verify(forge(header("JWT"), logoutClaims()))).toEqual({ ok: false, code: "typ_mismatch" });
  });

  it("refuses a token another key signed (a forged sign-out)", async () => {
    expect((await verify(forge(header(), logoutClaims(), stranger.privateKey))).ok).toBe(false);
  });

  it("refuses a token for another product (aud: a sign-out meant for Fennec is not Corsac's)", async () => {
    expect(await verify(forge(header(), logoutClaims({ aud: "fennec" })))).toEqual({ ok: false, code: "aud_mismatch" });
  });

  it("refuses another issuer", async () => {
    expect(await verify(forge(header(), logoutClaims({ iss: "https://evil.example" })))).toEqual({
      ok: false,
      code: "iss_mismatch",
    });
  });

  it("refuses a token without the back-channel event (any other JWT from these keys)", async () => {
    expect(await verify(forge(header(), logoutClaims({ events: undefined })))).toEqual({ ok: false, code: "claims_invalid" });
    expect(await verify(forge(header(), logoutClaims({ events: { other: {} } })))).toEqual({
      ok: false,
      code: "claims_invalid",
    });
  });

  it("refuses a token carrying a nonce (section 2.6: it would pass for an ID token)", async () => {
    expect(await verify(forge(header(), logoutClaims({ nonce: "n" })))).toEqual({ ok: false, code: "claims_invalid" });
  });

  it("refuses a token naming no session (this suite never signs a person out of every browser)", async () => {
    expect(await verify(forge(header(), logoutClaims({ sid: undefined })))).toEqual({ ok: false, code: "claims_invalid" });
  });

  it("refuses an expired token, and one that lives too long (a captured token replayed later)", async () => {
    expect(
      await verify(forge(header(), logoutClaims({ iat: NOW_SEC - 600, exp: NOW_SEC - 300 }))),
    ).toEqual({ ok: false, code: "expired" });
    expect(await verify(forge(header(), logoutClaims({ exp: NOW_SEC + 3600 })))).toEqual({
      ok: false,
      code: "lifetime_too_long",
    });
  });
});

describe("a sign-in assertion's sid", () => {
  const client = createAssertionClient({ issuer: ISSUER, appId: APP, fetchImpl, clock: () => NOW });
  const assertion = (over: Record<string, unknown> = {}) =>
    forge(header("JWT"), {
      iss: ISSUER,
      aud: APP,
      sub: "idn_alice",
      iat: NOW_SEC,
      exp: NOW_SEC + 120,
      jti: "asr_01",
      email: "alice@example.com",
      name: "Alice",
      orgId: "org_1",
      app_user_id: null,
      app_role: "member",
      grants: [],
      ...over,
    });

  it("is read when Admin sends one", async () => {
    const result = await client.verify(assertion({ sid: "sid_browser_one" }));
    expect(result.ok && result.claims.sid).toBe("sid_browser_one");
  });

  it("is absent from an issuer that sends none (an older Admin, Foxden Cloud)", async () => {
    const result = await client.verify(assertion());
    expect(result.ok && "sid" in result.claims).toBe(false);
  });

  it("refuses one that is not a string", async () => {
    expect(await client.verify(assertion({ sid: 7 }))).toEqual({ ok: false, code: "claims_invalid" });
  });

  it("refuses a logout token presented as a sign-in (typ confusion, the other way)", async () => {
    expect(await client.verify(forge(header(), logoutClaims()))).toEqual({ ok: false, code: "typ_mismatch" });
  });
});
