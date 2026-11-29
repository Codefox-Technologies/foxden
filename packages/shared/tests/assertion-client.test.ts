/**
 * The assertion verifier's attack suite.
 *
 * This is the one place in the suite where a bug is a silent authentication
 * bypass in two products at once, so every token below is **forged by hand**
 * with `node:crypto` rather than produced by the library that verifies it. A
 * suite that signs with jose and verifies with jose mostly proves jose agrees
 * with itself; the interesting inputs are the ones a signing library refuses to
 * produce — `alg: none`, an unknown `crit`, a 32-byte MAC where a 64-byte
 * signature belongs, a signature respelled with padding.
 *
 * Each `it` names the attack it closes. The list is the frozen contract's
 * ("Named-attack tests the verifier must carry") plus the malleability
 * findings from the amendments.
 */

import { createHmac, generateKeyPairSync, sign as cryptoSign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { calculateJwkThumbprint, type JWK } from "jose";
import {
  ASSERTION_CLOCK_SKEW_SECONDS,
  ASSERTION_MAX_LIFETIME_SECONDS,
  createAssertionClient,
  createAssertionClientFromEnv,
  type AssertionClient,
} from "../src/assertions/index.ts";
import { SIGNATURE_HEADER, verifySignature } from "../src/contracts/hmac.ts";

// Rig: two Ed25519 keypairs (active + next), one EC key, a hand forger, and a
// JWKS endpoint we can rewrite and count.

const ISSUER = "https://auth.codefox.ai";
const APP = "recall" as const;
const NOW = new Date("2026-07-28T12:00:00.000Z");
const NOW_SEC = Math.floor(NOW.getTime() / 1000);

const b64u = (value: string): string => Buffer.from(value, "utf8").toString("base64url");

function ed25519() {
  return generateKeyPairSync("ed25519");
}

const active = ed25519();
const next = ed25519();
const stranger = ed25519();
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });

const publicJwk = (key: KeyObject): JWK => key.export({ format: "jwk" }) as JWK;

/** A published JWKS entry, `kid` = RFC 7638 thumbprint, exactly as the service. */
async function published(key: KeyObject): Promise<JWK> {
  const jwk = publicJwk(key);
  return { ...jwk, kid: await calculateJwkThumbprint(jwk, "sha256"), use: "sig", alg: "EdDSA" };
}

let ACTIVE: JWK;
let NEXT: JWK;

/** Claims the contract specifies, with an override hook. `undefined` deletes. */
function claims(over: Record<string, unknown> = {}): Record<string, unknown> {
  const base: Record<string, unknown> = {
    iss: ISSUER,
    aud: APP,
    sub: "idn_alice",
    exp: NOW_SEC + ASSERTION_MAX_LIFETIME_SECONDS,
    iat: NOW_SEC,
    jti: "asr_01",
    email: "alice@codefox.ai",
    name: "Alice",
    orgId: "org_codefox_ai",
    app_user_id: "usr_1",
    app_role: "member",
    grants: [{ app: "recall", role: "member" }],
  };
  for (const [key, value] of Object.entries(over)) {
    if (value === undefined) delete base[key];
    else base[key] = value;
  }
  return base;
}

/**
 * Forge a compact JWS by hand. Every part is ours: the header (so we can write
 * `alg: none`), the payload, and how the signature is produced and spelled.
 */
function forge(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  options: { key?: KeyObject; signature?: string } = {},
): string {
  const head = b64u(JSON.stringify(header));
  const body = b64u(JSON.stringify(payload));
  const signature =
    options.signature ??
    cryptoSign(null, Buffer.from(`${head}.${body}`, "ascii"), options.key ?? active.privateKey).toString(
      "base64url",
    );
  return `${head}.${body}.${signature}`;
}

/** A well-formed assertion signed by the active key. */
function good(over: Record<string, unknown> = {}): string {
  return forge({ alg: "EdDSA", kid: ACTIVE.kid, typ: "JWT" }, claims(over));
}

interface Stub {
  fetchImpl: typeof fetch;
  jwksCalls: number;
  keys: JWK[];
  /** Next answer from `POST /api/token`. */
  tokenResponse: () => Response;
  /** Next answer from `POST /api/link`. */
  linkResponse: () => Response;
  requests: { url: string; body: string; headers: Headers }[];
}

function makeStub(keys: JWK[]): Stub {
  const stub: Stub = {
    jwksCalls: 0,
    keys,
    tokenResponse: () => new Response("{}", { status: 200 }),
    linkResponse: () => new Response("{}", { status: 200 }),
    requests: [],
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/.well-known/jwks.json")) {
        stub.jwksCalls += 1;
        return new Response(JSON.stringify({ keys: stub.keys }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      stub.requests.push({
        url,
        body: String(init?.body ?? ""),
        headers: new Headers(init?.headers),
      });
      if (url.endsWith("/api/token")) return stub.tokenResponse();
      if (url.endsWith("/api/link")) return stub.linkResponse();
      throw new Error(`unexpected fetch: ${url}`);
    }) as typeof fetch,
  };
  return stub;
}

let stub: Stub;
let now: Date;
let client: AssertionClient;

const makeClient = (over: Record<string, unknown> = {}): AssertionClient =>
  createAssertionClient({
    issuer: ISSUER,
    appId: APP,
    fetchImpl: stub.fetchImpl,
    clock: () => now,
    ...over,
  });

beforeEach(async () => {
  ACTIVE ??= await published(active.publicKey);
  NEXT ??= await published(next.publicKey);
  stub = makeStub([ACTIVE, NEXT]);
  now = NOW;
  client = makeClient();
});

// The rig itself must be able to succeed, or every rejection below is vacuous

describe("a well-formed assertion", () => {
  it("verifies, and yields exactly the claims the contract specifies", async () => {
    const result = await client.verify(good());
    expect(result).toEqual({
      ok: true,
      claims: {
        iss: ISSUER,
        aud: "recall",
        sub: "idn_alice",
        exp: NOW_SEC + 120,
        iat: NOW_SEC,
        jti: "asr_01",
        email: "alice@codefox.ai",
        name: "Alice",
        orgId: "org_codefox_ai",
        app_user_id: "usr_1",
        app_role: "member",
        grants: [{ app: "recall", role: "member" }],
      },
    });
  });

  it("accepts a first login, where the app has no id for this person yet", async () => {
    const result = await client.verify(good({ app_user_id: null, name: undefined }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.claims.app_user_id).toBeNull();
      expect(result.claims.name).toBeNull();
    }
  });

  it("carries auth_time when the issuer sends it (amendment S4), and leaves it out when not", async () => {
    const sent = await client.verify(good({ auth_time: NOW_SEC - 30 }));
    expect(sent.ok && sent.claims.auth_time).toBe(NOW_SEC - 30);
    const absent = await client.verify(good());
    expect(absent.ok && "auth_time" in absent.claims).toBe(false);
  });

  it("an ill-typed auth_time is rejected, never ignored (a step-up must not read a string as fresh)", async () => {
    for (const bad of ["1731758400", 1.5, -1, 0, null, true]) {
      const result = await client.verify(good({ auth_time: bad }));
      expect(result, String(bad)).toEqual({ ok: false, code: "claims_invalid" });
    }
  });

  it("fetches the JWKS once and serves later verifications from cache", async () => {
    await client.verify(good());
    await client.verify(good({ jti: "asr_02" }));
    expect(stub.jwksCalls).toBe(1);
  });
});

// Algorithm confusion

describe("algorithm confusion", () => {
  it("alg: none token is rejected", async () => {
    // The canonical unsecured JWT: three parts, empty signature.
    const unsecured = forge({ alg: "none", kid: ACTIVE.kid, typ: "JWT" }, claims(), { signature: "" });
    expect(await client.verify(unsecured)).toEqual({ ok: false, code: "malformed" });

    // And the variant that survives a naive "must have three non-empty parts"
    // check by carrying a 64-byte signature nobody looks at. This one has to be
    // refused *by the pin*, which is what the code says.
    const withGarbage = forge({ alg: "none", kid: ACTIVE.kid, typ: "JWT" }, claims(), {
      signature: Buffer.alloc(64, 7).toString("base64url"),
    });
    expect(await client.verify(withGarbage)).toEqual({ ok: false, code: "alg_not_pinned" });
  });

  it("HS256 token signed with the public key as the HMAC secret is rejected", async () => {
    // The textbook confusion: the verifier is *told* the token is symmetric, so
    // it reaches for the only key it has — the published public key — and uses
    // it as an HMAC secret. Anyone who can read the JWKS can then mint tokens.
    // Refused because the algorithm is a constant here, never a header lookup.
    const secret = Buffer.from(String(ACTIVE.x), "base64url");
    const head = b64u(JSON.stringify({ alg: "HS256", kid: ACTIVE.kid, typ: "JWT" }));
    const body = b64u(JSON.stringify(claims()));
    const mac = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");

    expect(await client.verify(`${head}.${body}.${mac}`)).toEqual({
      ok: false,
      code: "alg_not_pinned",
    });
  });

  it("EdDSA spelled as Ed25519 is still refused — the pin is a string equality", async () => {
    const token = forge({ alg: "Ed25519", kid: ACTIVE.kid, typ: "JWT" }, claims());
    expect(await client.verify(token)).toEqual({ ok: false, code: "alg_not_pinned" });
  });
});

// Audience, issuer, expiry, lifetime

describe("claims", () => {
  it("assertion with the wrong aud is rejected", async () => {
    // An assertion minted for the CRM must not open a Recall session. This is
    // the whole reason `aud` is one exact app id.
    expect(await client.verify(good({ aud: "fennec" }))).toEqual({ ok: false, code: "aud_mismatch" });
  });

  it("an aud that is a list rather than one exact app id is rejected", async () => {
    // jose would accept a list containing our id. The contract says one app,
    // and a token good for two audiences is audience confusion by construction.
    expect(await client.verify(good({ aud: ["recall", "fennec"] }))).toEqual({
      ok: false,
      code: "aud_mismatch",
    });
  });

  it("assertion with the wrong iss is rejected", async () => {
    for (const iss of [
      "https://auth.codefox.ai.evil.test",
      "https://evil.test",
      "https://auth.codefox.ai/../",
      "",
    ]) {
      expect(await client.verify(good({ iss })), iss).toEqual({ ok: false, code: "iss_mismatch" });
    }
  });

  it("expired assertion is rejected at exactly exp+skew", async () => {
    const token = good();
    const exp = NOW_SEC + ASSERTION_MAX_LIFETIME_SECONDS;

    now = new Date((exp + ASSERTION_CLOCK_SKEW_SECONDS - 1) * 1000);
    expect((await client.verify(token)).ok, "one second inside the allowance").toBe(true);

    now = new Date((exp + ASSERTION_CLOCK_SKEW_SECONDS) * 1000);
    expect(await client.verify(token), "the boundary itself").toEqual({ ok: false, code: "expired" });

    now = new Date((exp + ASSERTION_CLOCK_SKEW_SECONDS + 3600) * 1000);
    expect(await client.verify(token)).toEqual({ ok: false, code: "expired" });
  });

  it("assertion with no exp is rejected", async () => {
    // Not "no expiry check" — a token with no `exp` is a token that never dies,
    // and a verifier that shrugs at a missing claim is how one gets minted.
    expect(await client.verify(good({ exp: undefined }))).toEqual({
      ok: false,
      code: "claims_invalid",
    });
  });

  it("iat in the future is rejected", async () => {
    expect(
      await client.verify(good({ iat: NOW_SEC + ASSERTION_CLOCK_SKEW_SECONDS + 1, exp: NOW_SEC + 180 })),
    ).toEqual({ ok: false, code: "iat_in_future" });

    // The skew allowance itself still verifies — this is a clock difference,
    // not an attack, and refusing it would break logins on a drifting box.
    expect(
      (await client.verify(good({ iat: NOW_SEC + ASSERTION_CLOCK_SKEW_SECONDS, exp: NOW_SEC + 180 })))
        .ok,
    ).toBe(true);
  });

  it("no iat is rejected", async () => {
    expect(await client.verify(good({ iat: undefined }))).toEqual({
      ok: false,
      code: "claims_invalid",
    });
  });

  it("exp - iat > 120s is rejected", async () => {
    // Policy, not expiry: this token is *not* expired. The ceiling is what
    // bounds the damage of a leaked assertion no matter when it leaks.
    const overLong = good({ iat: NOW_SEC, exp: NOW_SEC + ASSERTION_MAX_LIFETIME_SECONDS + 1 });
    expect(await client.verify(overLong)).toEqual({ ok: false, code: "lifetime_too_long" });
    expect((await client.verify(good())).ok, "exactly at the ceiling").toBe(true);
  });

  it("a missing or ill-typed required claim is rejected, never defaulted", async () => {
    for (const over of [
      { sub: undefined },
      { sub: "" },
      { jti: undefined },
      { orgId: undefined },
      { orgId: 42 },
      { email: undefined },
      { app_role: undefined },
      { grants: undefined },
      { grants: "member" },
      { grants: [{ app: "recall" }] },
      { name: 7 },
      { app_user_id: false },
    ]) {
      const label = JSON.stringify(over);
      expect(await client.verify(good(over)), label).toEqual({ ok: false, code: "claims_invalid" });
    }
  });
});

// Token malleability — the amendments' critical finding

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

describe("token malleability", () => {
  it("base64url non-canonical: signature with trailing junk is rejected", async () => {
    const token = good();
    const [head, body, signature = ""] = token.split(".");
    const junked = `${head}.${body}.${signature}$$`;

    // The finding itself, asserted rather than described: Node's decoder drops
    // characters it does not recognise, so these two *different strings* are
    // one signature. A `Set<string>` of used tokens sees two entries.
    expect(Buffer.from(`${signature}$$`, "base64url").equals(Buffer.from(signature, "base64url"))).toBe(
      true,
    );
    expect(junked).not.toBe(token);

    expect(await client.verify(junked)).toEqual({ ok: false, code: "malformed" });
  });

  it("'='-padded signature is rejected", async () => {
    const [head, body, signature = ""] = good().split(".");
    const padded = `${signature}==`;
    expect(Buffer.from(padded, "base64url").equals(Buffer.from(signature, "base64url"))).toBe(true);

    expect(await client.verify(`${head}.${body}.${padded}`)).toEqual({ ok: false, code: "malformed" });
  });

  it("non-canonical trailing bits in the signature are rejected", async () => {
    // 64 bytes is 512 bits; 86 base64url characters carry 516. The four spare
    // bits in the last character are ignored on decode, so flipping them yields
    // a different string for the identical signature — the same malleability
    // with none of the obviously-invalid characters to grep for.
    const [head, body, signature = ""] = good().split(".");
    const last = signature.charCodeAt(85);
    const respelled =
      signature.slice(0, 85) + BASE64URL_ALPHABET[BASE64URL_ALPHABET.indexOf(String.fromCharCode(last)) | 0b1111];

    expect(respelled).not.toBe(signature);
    expect(Buffer.from(respelled, "base64url").equals(Buffer.from(signature, "base64url"))).toBe(true);

    expect(await client.verify(`${head}.${body}.${respelled}`)).toEqual({
      ok: false,
      code: "malformed",
    });
  });

  it("single-use dedup must key on jti, never on the token string", async () => {
    // The rule this module documents, demonstrated end to end. Two spellings,
    // one signature, one `jti`. A consumer keying single-use on the token
    // string would treat the second as new; keying on `jti` does not.
    const token = good();
    const [head, body, signature = ""] = token.split(".");
    const respelled = `${head}.${body}.${signature}==`;

    const first = await client.verify(token);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const seenTokens = new Set([token]);
    expect(seenTokens.has(respelled), "string-keyed dedup does not catch the respelling").toBe(false);

    const seenJti = new Set([first.claims.jti]);
    const second = await client.verify(respelled);
    // This verifier refuses the respelling outright, so the second use never
    // reaches a store. The `jti` rule is the belt for consumers that dedupe
    // somewhere this verifier is not.
    expect(second).toEqual({ ok: false, code: "malformed" });
    expect(seenJti.has(first.claims.jti)).toBe(true);
  });
});

// Structure

describe("token structure", () => {
  it("4-segment JWE-shaped token is rejected", async () => {
    const [head, body, signature] = good().split(".");
    expect(await client.verify(`${head}.${body}.${signature}.${signature}`)).toEqual({
      ok: false,
      code: "malformed",
    });
    // And the five-part compact JWE it is imitating.
    expect(await client.verify(`${head}..${body}..${signature}`)).toEqual({
      ok: false,
      code: "malformed",
    });
  });

  it("signature length != 64 bytes is rejected", async () => {
    for (const bytes of [0, 1, 32, 63, 65, 128]) {
      const signature = Buffer.alloc(bytes, 3).toString("base64url");
      const token = forge({ alg: "EdDSA", kid: ACTIVE.kid, typ: "JWT" }, claims(), { signature });
      expect(await client.verify(token), `${bytes} bytes`).toEqual({ ok: false, code: "malformed" });
    }
  });

  it("unknown crit header is rejected, never ignored", async () => {
    // `crit` means "refuse unless you implement these". Ignoring it inverts its
    // meaning, which is why it cannot be skipped over as an unknown field.
    const token = forge(
      { alg: "EdDSA", kid: ACTIVE.kid, typ: "JWT", crit: ["codefox-step-up"], "codefox-step-up": true },
      claims(),
    );
    expect(await client.verify(token)).toEqual({ ok: false, code: "crit_unsupported" });

    // Even an extension the library *does* implement: this contract defines no
    // extensions at all, so accepting one would be accepting a token shape the
    // issuer never agreed to mint.
    const b64 = forge({ alg: "EdDSA", kid: ACTIVE.kid, typ: "JWT", crit: ["b64"], b64: true }, claims());
    expect(await client.verify(b64)).toEqual({ ok: false, code: "crit_unsupported" });
  });

  it("a header that is not JSON, not an object, or has no typ/kid is rejected", async () => {
    const body = b64u(JSON.stringify(claims()));
    const sig = Buffer.alloc(64, 1).toString("base64url");
    expect(await client.verify(`${b64u("not json")}.${body}.${sig}`)).toEqual({
      ok: false,
      code: "malformed",
    });
    expect(await client.verify(`${b64u('["EdDSA"]')}.${body}.${sig}`)).toEqual({
      ok: false,
      code: "malformed",
    });
    expect(await client.verify(forge({ alg: "EdDSA", kid: ACTIVE.kid }, claims()))).toEqual({
      ok: false,
      code: "typ_mismatch",
    });
    expect(await client.verify(forge({ alg: "EdDSA", typ: "JWT" }, claims()))).toEqual({
      ok: false,
      code: "kid_unknown",
    });
  });

  it("an oversized token is refused before anything parses it", async () => {
    const token = good({ email: `${"a".repeat(9000)}@codefox.ai` });
    expect(token.length).toBeGreaterThan(8192);
    expect(await client.verify(token)).toEqual({ ok: false, code: "malformed" });
    expect(stub.jwksCalls, "no key fetch for a token we already refused").toBe(0);
  });

  it("garbage is refused without contacting the issuer", async () => {
    for (const junk of ["", ".", "..", "a.b", "not-a-token", " . . "]) {
      expect(await client.verify(junk), JSON.stringify(junk)).toEqual({ ok: false, code: "malformed" });
    }
    expect(stub.jwksCalls).toBe(0);
  });
});

// Keys: signature, JWKS entries, rotation, refetch amplification

describe("keys and the JWKS", () => {
  it("a token signed by a key we do not publish is rejected", async () => {
    const token = forge({ alg: "EdDSA", kid: ACTIVE.kid, typ: "JWT" }, claims(), {
      key: stranger.privateKey,
    });
    expect(await client.verify(token)).toEqual({ ok: false, code: "signature_invalid" });
  });

  it("a payload edited after signing is rejected", async () => {
    const [head, , signature] = good().split(".");
    const tampered = `${head}.${b64u(JSON.stringify(claims({ app_role: "admin" })))}.${signature}`;
    expect(await client.verify(tampered)).toEqual({ ok: false, code: "signature_invalid" });
  });

  it("JWKS entry whose kty/crv is not OKP/Ed25519 is rejected even on a kid match", async () => {
    const ecJwk = ec.publicKey.export({ format: "jwk" }) as JWK;
    const token = good();

    // (a) the only entry under our kid is an EC key
    stub.keys = [{ ...ecJwk, kid: ACTIVE.kid, use: "sig" }];
    expect(await makeClient().verify(token)).toEqual({ ok: false, code: "kid_unknown" });

    // (b) the real key is published too. jose's own selection would find it and
    // verify happily; one kid answering with two key types is kid confusion,
    // and this refuses whichever entry was picked.
    stub.keys = [ACTIVE, { ...ecJwk, kid: ACTIVE.kid, use: "sig" }];
    expect(await makeClient().verify(token)).toEqual({ ok: false, code: "kid_unknown" });
  });

  it("an assertion signed by the next key verifies before rotation", async () => {
    // The entire no-redeploy guarantee: `next` is published while `active` is
    // still signing, so consumers hold the key before it is ever used.
    const token = forge({ alg: "EdDSA", kid: NEXT.kid, typ: "JWT" }, claims(), {
      key: next.privateKey,
    });
    expect((await client.verify(token)).ok).toBe(true);
  });

  it("a retired-key assertion verifies within exp+skew, then stops", async () => {
    const retired = forge({ alg: "EdDSA", kid: ACTIVE.kid, typ: "JWT" }, claims(), {
      key: active.privateKey,
    });
    expect((await client.verify(retired)).ok, "still published").toBe(true);

    // The service drops the retired key once no live assertion can still carry
    // it. A client that has not cached it refuses immediately; a client holding
    // a cached copy refuses within JWKS_CACHE_MAX_AGE_MS, which is why the
    // contract makes the publication window skew + lifetime + that cache age.
    stub.keys = [NEXT];
    expect(await makeClient().verify(retired)).toEqual({ ok: false, code: "kid_unknown" });
  });

  it("unknown kid does not allow unbounded JWKS refetch", async () => {
    // Without a cooldown floor, each forged `kid` is one HTTP request at the
    // auth service — a signed-in-nobody turning a login endpoint into an
    // amplifier. jose re-fetches at most once per cooldown window.
    await client.verify(good());
    expect(stub.jwksCalls).toBe(1);

    for (let i = 0; i < 50; i += 1) {
      const token = forge({ alg: "EdDSA", kid: `kid_forged_${i}`, typ: "JWT" }, claims());
      expect(await client.verify(token), `attempt ${i}`).toEqual({ ok: false, code: "kid_unknown" });
    }
    expect(stub.jwksCalls, "50 unknown kids must not be 50 fetches").toBeLessThanOrEqual(2);
  });

  it("an unreachable JWKS refuses rather than throwing", async () => {
    const failing = makeClient({
      fetchImpl: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    expect(await failing.verify(good())).toEqual({ ok: false, code: "jwks_unavailable" });
  });

  it("a non-200 or unparseable JWKS refuses rather than trusting a stale nothing", async () => {
    const failing = makeClient({
      fetchImpl: (async () => new Response("nope", { status: 503 })) as typeof fetch,
    });
    expect(await failing.verify(good())).toEqual({ ok: false, code: "jwks_unavailable" });
  });
});

// redeem

describe("redeem", () => {
  it("posts the code and verifier, and returns verified claims", async () => {
    stub.tokenResponse = () =>
      new Response(JSON.stringify({ assertion: good(), expires_in: 120 }), { status: 200 });

    const result = await client.redeem("code_1", "verifier_1");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.expiresIn).toBe(120);
      expect(result.claims.sub).toBe("idn_alice");
    }
    const request = stub.requests.at(-1);
    expect(request?.url).toBe(`${ISSUER}/api/token`);
    expect(JSON.parse(String(request?.body))).toEqual({
      code: "code_1",
      code_verifier: "verifier_1",
      client_id: "recall",
    });
  });

  it("verifies what it redeemed — a forged assertion from the token endpoint is refused", async () => {
    // The endpoint is not a trusted channel just because we called it: DNS,
    // a proxy, or a compromised service all speak on it. Redemption verifies.
    stub.tokenResponse = () =>
      new Response(
        JSON.stringify({
          assertion: forge({ alg: "EdDSA", kid: ACTIVE.kid, typ: "JWT" }, claims(), {
            key: stranger.privateKey,
          }),
          expires_in: 120,
        }),
        { status: 200 },
      );
    expect(await client.redeem("code_1", "verifier_1")).toEqual({
      ok: false,
      code: "signature_invalid",
    });
  });

  it("passes through a refusal code from the closed list, and nothing else", async () => {
    stub.tokenResponse = () => new Response(JSON.stringify({ error: "code_replayed" }), { status: 400 });
    expect(await client.redeem("c", "v")).toEqual({ ok: false, code: "code_replayed" });

    // A body carrying prose — an upstream proxy's HTML, a stack trace, an
    // email address — never becomes a code this consumer logs.
    stub.tokenResponse = () =>
      new Response(JSON.stringify({ error: "alice@codefox.ai is suspended" }), { status: 400 });
    expect(await client.redeem("c", "v")).toEqual({ ok: false, code: "http_error" });

    stub.tokenResponse = () => new Response("<html>502</html>", { status: 502 });
    expect(await client.redeem("c", "v")).toEqual({ ok: false, code: "http_error" });
  });

  it("reports a transport failure and a malformed success body distinctly", async () => {
    stub.tokenResponse = () => {
      throw new TypeError("fetch failed");
    };
    expect(await client.redeem("c", "v")).toEqual({ ok: false, code: "transport_error" });

    stub.tokenResponse = () => new Response(JSON.stringify({ assertion: 42 }), { status: 200 });
    expect(await client.redeem("c", "v")).toEqual({ ok: false, code: "response_invalid" });
  });
});

// reportLink

describe("reportLink", () => {
  const SECRET = "link-secret";

  it("signs the body under the house timestamped-HMAC convention", async () => {
    const linked = makeClient({ linkSecret: SECRET });
    expect(await linked.reportLink({ identityId: "idn_alice", externalUserId: "usr_1" })).toEqual({
      ok: true,
    });

    const request = stub.requests.at(-1);
    expect(request?.url).toBe(`${ISSUER}/api/link`);
    expect(JSON.parse(String(request?.body))).toEqual({
      identityId: "idn_alice",
      app: "recall",
      externalUserId: "usr_1",
    });

    const timestamp = request?.headers.get("x-codefox-timestamp");
    expect(timestamp).toBe(String(Math.floor(NOW.getTime() / 1000)));
    // Verified with the package's own verifier, not a re-implementation: if the
    // two ever disagree, this fails rather than the CRM's route at 3am.
    expect(
      verifySignature(
        `${timestamp}.${String(request?.body)}`,
        SECRET,
        request?.headers.get(SIGNATURE_HEADER) ?? null,
      ),
    ).toBe(true);
  });

  it("a captured body cannot be replayed under a fresh timestamp", async () => {
    // The timestamp is inside the signed string. If it were only a header, the
    // service's ±300s replay window would be decoration: an attacker would
    // resend yesterday's signed body with today's timestamp.
    const linked = makeClient({ linkSecret: SECRET });
    await linked.reportLink({ identityId: "idn_alice", externalUserId: "usr_1" });
    const request = stub.requests.at(-1);

    const replayed = String(Math.floor(NOW.getTime() / 1000) + 400);
    expect(
      verifySignature(
        `${replayed}.${String(request?.body)}`,
        SECRET,
        request?.headers.get(SIGNATURE_HEADER) ?? null,
      ),
    ).toBe(false);
  });

  it("refuses to send unsigned when no link secret was configured", async () => {
    expect(await client.reportLink({ identityId: "idn_alice", externalUserId: "usr_1" })).toEqual({
      ok: false,
      code: "link_not_configured",
    });
    expect(stub.requests).toEqual([]);
  });

  it("surfaces a refusal as a code, never as a thrown error", async () => {
    const linked = makeClient({ linkSecret: SECRET });
    stub.linkResponse = () => new Response(JSON.stringify({ error: "server_error" }), { status: 500 });
    expect(await linked.reportLink({ identityId: "idn_a", externalUserId: "u" })).toEqual({
      ok: false,
      code: "server_error",
    });
  });
});

// Configuration

describe("configuration", () => {
  it("trims a trailing slash so one env typo is not a permanent iss mismatch", async () => {
    const trailing = makeClient({ issuer: `${ISSUER}/` });
    expect((await trailing.verify(good())).ok).toBe(true);
  });

  it("refuses to build a client on an issuer that is not an absolute URL", () => {
    expect(() => makeClient({ issuer: "auth.codefox.ai" })).toThrow(TypeError);
    expect(() => makeClient({ issuer: "" })).toThrow(TypeError);
  });

  it("reads the environment only in the FromEnv helper, and fails closed there", () => {
    expect(() =>
      createAssertionClientFromEnv(APP, { ...process.env, CODEFOX_AUTH_ISSUER: undefined }),
    ).toThrow(TypeError);
    const built = createAssertionClientFromEnv(APP, {
      ...process.env,
      CODEFOX_AUTH_ISSUER: ISSUER,
      CODEFOX_AUTH_LINK_SECRET: "s",
    });
    expect(typeof built.verify).toBe("function");
  });

  it("derives the JWKS URL from the issuer, and lets it be overridden", async () => {
    await makeClient({ jwksUri: `${ISSUER}/keys/.well-known/jwks.json` }).verify(good());
    expect(stub.jwksCalls).toBe(1);
  });
});

// Dependency boundary — the runtime graph, not a grep

const SRC = new URL("../src/", import.meta.url);

const decomment = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

/** Specifiers a module pulls in **at run time** — `import type` is erased. */
function valueImportsOf(relPath: string): string[] {
  const source = decomment(readFileSync(new URL(relPath, SRC), "utf8"));
  const out: string[] = [];
  const withFrom = /\b(import|export)((?:(?!\bfrom\b)[\s\S])*?)\bfrom\s*["']([^"']+)["']/g;
  for (const match of source.matchAll(withFrom)) {
    if (/^\s+type\b/.test(match[2] ?? "")) continue;
    out.push(match[3] as string);
  }
  for (const match of source.matchAll(/\bimport\s*["']([^"']+)["']/g)) out.push(match[1] as string);
  return out;
}

function reachableFrom(entry: string): { files: string[]; bare: string[] } {
  const seen = new Set<string>();
  const bare = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of valueImportsOf(file)) {
      if (spec.startsWith(".")) queue.push(new URL(spec, new URL(file, SRC)).href.slice(SRC.href.length));
      else bare.add(spec);
    }
  }
  return { files: [...seen].sort(), bare: [...bare].sort() };
}

describe("package boundaries", () => {
  it("the assertions subpath depends on jose and nothing else", () => {
    // This is what "scoped exactly the way next-auth is scoped to ./auth" has
    // to mean mechanically. In particular: no zod. Reaching for `APP_IDS` or
    // `isRoleValid` to check the grant vocabulary here would drag
    // `contracts/events.ts` — and zod — into a plain-Node worker's graph. That
    // check belongs in the consumer, which already imports
    // `@codefox/shared/auth/grants` for `evaluateAccess`.
    const graph = reachableFrom("assertions/index.ts");
    expect(graph.bare).toEqual(["jose", "node:crypto"]);
    expect(graph.files).toEqual([
      "assertions/client.ts",
      "assertions/index.ts",
      "assertions/types.ts",
      "contracts/hmac.ts",
    ]);
  });

  it("/tenancy stays free of jose, and of everything else", () => {
    const graph = reachableFrom("tenancy/index.ts");
    expect(graph.bare).toEqual([]);
    expect(graph.files).toEqual(["tenancy/domains.ts", "tenancy/index.ts", "tenancy/store.ts"]);
  });

  it("the AppId edge really is type-only, so the walk above is not blind", () => {
    const source = readFileSync(new URL("assertions/types.ts", SRC), "utf8");
    expect(source).toContain('import type { AppId } from "../contracts/events.ts"');
    expect(valueImportsOf("assertions/types.ts")).toEqual([]);
    expect(valueImportsOf("assertions/client.ts")).toContain("jose");
  });
});
