import { describe, expect, it, vi } from "vitest";
import {
  decodeIdTokenClaims,
  exchangeGoogleCode,
  newAuthorizationRequest,
  SIGNIN_SCOPES,
  statesMatch,
  type GoogleOidcConfig,
} from "../src/auth/oidc.ts";

/**
 * The claim checks in `oidc.ts` are the entire security boundary of Google
 * sign-in for the two products that do not use Auth.js. Every test below names
 * the attack it refuses, per the package convention.
 */

const config: GoogleOidcConfig = {
  clientId: "client-a.apps.googleusercontent.com",
  clientSecret: "secret",
  redirectUri: "https://crm.codefox.ai/api/auth/google/callback",
};

const NONCE = "nonce-for-this-attempt";

/** Build an unsigned JWT with the given payload — the code flow never checks
 *  the signature (see the note on `exchangeGoogleCode`), so tests need not
 *  produce a real one. */
function idToken(claims: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "RS256" })}.${encode(claims)}.signature`;
}

function validClaims(overrides: Record<string, unknown> = {}) {
  return {
    iss: "https://accounts.google.com",
    aud: config.clientId,
    sub: "108234",
    exp: Math.floor(Date.now() / 1000) + 3600,
    nonce: NONCE,
    email: "Alice@Codefox.ai",
    email_verified: true,
    name: "Alice",
    picture: "https://lh3.googleusercontent.com/a/x",
    ...overrides,
  };
}

function tokenEndpoint(claims: Record<string, unknown> | null, status = 200) {
  return vi.fn(async () =>
    claims === null
      ? new Response("{\"error\":\"invalid_grant\"}", { status })
      : new Response(JSON.stringify({ id_token: idToken(claims) }), { status }),
  ) as unknown as typeof fetch;
}

describe("authorization request", () => {
  it("asks for sign-in scopes only — never the mailbox", () => {
    // Merging sign-in with Fennec's Gmail/Calendar consent would mean a
    // declined mailbox reads as a failed login.
    const { url } = newAuthorizationRequest(config);
    const scope = new URL(url).searchParams.get("scope");
    expect(scope).toBe(SIGNIN_SCOPES.join(" "));
    expect(scope).not.toContain("gmail");
    expect(scope).not.toContain("calendar");
  });

  it("mints a distinct single-use state and nonce per attempt", () => {
    const a = newAuthorizationRequest(config);
    const b = newAuthorizationRequest(config);
    expect(a.state).not.toBe(b.state);
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.state).not.toBe(a.nonce);
    expect(new URL(a.url).searchParams.get("state")).toBe(a.state);
    expect(new URL(a.url).searchParams.get("nonce")).toBe(a.nonce);
  });

  it("requests no offline access — a refresh token with no reader is a breach with no upside", () => {
    const url = new URL(newAuthorizationRequest(config).url);
    expect(url.searchParams.get("access_type")).toBe("online");
  });

  it("a step-up asks Google to sign the person in again (prompt=login, max_age) and is otherwise unchanged", () => {
    const url = new URL(newAuthorizationRequest(config, { prompt: "login", maxAge: 0, loginHint: "alice@codefox.ai" }).url);
    expect([url.searchParams.get("prompt"), url.searchParams.get("max_age"), url.searchParams.get("login_hint")]).toEqual(["login", "0", "alice@codefox.ai"]);
    expect(new URL(newAuthorizationRequest(config).url).searchParams.has("max_age")).toBe(false);
  });
});

describe("auth_time (a step-up's proof of a fresh sign-in)", () => {
  it("is carried when Google sends it, and is null — never a guess — when it does not", async () => {
    const at = Math.floor(Date.now() / 1000) - 5;
    const sent = await exchangeGoogleCode(config, "code", { nonce: NONCE, fetchImpl: tokenEndpoint(validClaims({ auth_time: at })) });
    expect(sent).toMatchObject({ ok: true, identity: { authTime: at } });
    for (const auth_time of [undefined, "1700000000", null]) {
      const r = await exchangeGoogleCode(config, "code", { nonce: NONCE, fetchImpl: tokenEndpoint(validClaims({ auth_time })) });
      expect(r).toMatchObject({ ok: true, identity: { authTime: null } });
    }
  });
});

describe("statesMatch", () => {
  it("ATTACK: a callback carrying no state must not pass the CSRF check", () => {
    // `null === null` and `"" === ""` are both true, and both mean the check
    // could not run. Two absent values are never a match.
    expect(statesMatch(null, null)).toBe(false);
    expect(statesMatch("", "")).toBe(false);
    expect(statesMatch(undefined, "abc")).toBe(false);
    expect(statesMatch("abc", null)).toBe(false);
  });

  it("matches equal values and rejects unequal ones", () => {
    expect(statesMatch("abc", "abc")).toBe(true);
    expect(statesMatch("abc", "abd")).toBe(false);
    expect(statesMatch("abc", "abcd")).toBe(false);
  });
});

describe("exchangeGoogleCode claim checks", () => {
  it("returns the identity for a well-formed token", async () => {
    const result = await exchangeGoogleCode(config, "code", {
      nonce: NONCE,
      fetchImpl: tokenEndpoint(validClaims()),
    });
    expect(result).toMatchObject({
      ok: true,
      identity: {
        provider: "google",
        subject: "108234",
        // Normalized: the address is compared against stored rows that are
        // themselves lowercased.
        email: "alice@codefox.ai",
        emailVerified: true,
        name: "Alice",
      },
    });
  });

  it("ATTACK: a token minted for another Codefox OAuth client is refused", async () => {
    // Two apps, two clients. A copy-pasted client id is how one app ends up
    // accepting the other's tokens, and `aud` is the only thing that catches it.
    const result = await exchangeGoogleCode(config, "code", {
      nonce: NONCE,
      fetchImpl: tokenEndpoint(validClaims({ aud: "client-b.apps.googleusercontent.com" })),
    });
    expect(result).toMatchObject({ ok: false, failure: "claims_rejected" });
  });

  it("accepts an aud array that contains our client, rejects one that does not", async () => {
    const withUs = await exchangeGoogleCode(config, "code", {
      nonce: NONCE,
      fetchImpl: tokenEndpoint(validClaims({ aud: ["other", config.clientId] })),
    });
    expect(withUs.ok).toBe(true);

    const withoutUs = await exchangeGoogleCode(config, "code", {
      nonce: NONCE,
      fetchImpl: tokenEndpoint(validClaims({ aud: ["other", "another"] })),
    });
    expect(withoutUs).toMatchObject({ ok: false, failure: "claims_rejected" });
  });

  it("ATTACK: an id_token replayed from a different login attempt is refused", async () => {
    const result = await exchangeGoogleCode(config, "code", {
      nonce: NONCE,
      fetchImpl: tokenEndpoint(validClaims({ nonce: "nonce-from-some-other-attempt" })),
    });
    expect(result).toMatchObject({ ok: false, failure: "claims_rejected" });
  });

  it("ATTACK: a token that simply omits the nonce is refused, not waved through", async () => {
    // Optional-if-present would make replay protection the attacker's choice.
    const claims = validClaims();
    delete (claims as Record<string, unknown>).nonce;
    const result = await exchangeGoogleCode(config, "code", {
      nonce: NONCE,
      fetchImpl: tokenEndpoint(claims),
    });
    expect(result).toMatchObject({ ok: false, failure: "claims_rejected" });
  });

  it("ATTACK: an unverified address never yields an identity", async () => {
    // The domain half of the address decides which org's data the caller reads.
    for (const value of [false, undefined, "true", 1]) {
      const claims = validClaims({ email_verified: value });
      if (value === undefined) delete (claims as Record<string, unknown>).email_verified;
      const result = await exchangeGoogleCode(config, "code", {
        nonce: NONCE,
        fetchImpl: tokenEndpoint(claims),
      });
      expect(result).toMatchObject({ ok: false, failure: "email_unverified" });
    }
  });

  it("ATTACK: an issuer other than Google is refused", async () => {
    const result = await exchangeGoogleCode(config, "code", {
      nonce: NONCE,
      fetchImpl: tokenEndpoint(validClaims({ iss: "https://accounts.evil.example" })),
    });
    expect(result).toMatchObject({ ok: false, failure: "claims_rejected" });
  });

  it("refuses an expired token, and a non-numeric exp (which must not accept by NaN)", async () => {
    const expired = await exchangeGoogleCode(config, "code", {
      nonce: NONCE,
      now: new Date(Date.now() + 7200_000),
      fetchImpl: tokenEndpoint(validClaims()),
    });
    expect(expired).toMatchObject({ ok: false, failure: "claims_rejected" });

    const garbage = await exchangeGoogleCode(config, "code", {
      nonce: NONCE,
      fetchImpl: tokenEndpoint(validClaims({ exp: "soon" })),
    });
    expect(garbage).toMatchObject({ ok: false, failure: "claims_rejected" });
  });

  it("tags a rejected code separately from a network failure — one is retryable", async () => {
    const rejected = await exchangeGoogleCode(config, "code", {
      nonce: NONCE,
      fetchImpl: tokenEndpoint(null, 400),
    });
    expect(rejected).toMatchObject({ ok: false, failure: "code_rejected" });

    const offline = await exchangeGoogleCode(config, "code", {
      nonce: NONCE,
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch,
    });
    expect(offline).toMatchObject({ ok: false, failure: "network_error" });
  });

  it("never throws — a stale code is a routine retry, not a 500", async () => {
    const shapes: Array<Record<string, unknown> | null> = [
      null,
      validClaims({ sub: "" }),
      validClaims({ email: 42 }),
    ];
    for (const shape of shapes) {
      await expect(
        exchangeGoogleCode(config, "code", { nonce: NONCE, fetchImpl: tokenEndpoint(shape) }),
      ).resolves.toMatchObject({ ok: false });
    }
  });

  it("posts the client secret and redirect_uri to the token endpoint", async () => {
    const fetchImpl = tokenEndpoint(validClaims());
    await exchangeGoogleCode(config, "the-code", { nonce: NONCE, fetchImpl });
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
    const body = new URLSearchParams(String((init as RequestInit).body));
    expect(body.get("code")).toBe("the-code");
    expect(body.get("client_secret")).toBe(config.clientSecret);
    expect(body.get("redirect_uri")).toBe(config.redirectUri);
    expect(body.get("grant_type")).toBe("authorization_code");
  });
});

describe("decodeIdTokenClaims", () => {
  it("returns null on anything malformed rather than throwing", () => {
    expect(decodeIdTokenClaims("not-a-jwt")).toBeNull();
    expect(decodeIdTokenClaims("a.b")).toBeNull();
    expect(decodeIdTokenClaims("a.!!!.c")).toBeNull();
    // A payload that is valid base64url but not a JSON object.
    expect(decodeIdTokenClaims(`a.${Buffer.from("[1,2]").toString("base64url")}.c`)).toBeNull();
  });
});
