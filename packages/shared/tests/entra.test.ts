import { describe, expect, it } from "vitest";
import {
  evaluateEntraIdentity,
  exchangeEntraCode,
  entraAuthorizeRequest,
  packEntraState,
  unpackEntraState,
  type EntraClaims,
} from "../src/auth/entra.ts";

const TENANT = "11111111-2222-3333-4444-555555555555";
const OTHER_TENANT = "99999999-8888-7777-6666-555555555555";
const ISS = `https://login.microsoftonline.com/${TENANT}/v2.0`;

const config = {
  clientId: "client-abc",
  clientSecret: "secret-xyz",
  redirectUri: "https://crm.example.com/api/auth/entra/callback",
  allowedTenants: [TENANT],
};

function claims(overrides: Partial<EntraClaims> = {}): EntraClaims {
  return {
    iss: ISS,
    aud: config.clientId,
    sub: "sub-1",
    oid: "oid-1",
    exp: Math.floor(Date.now() / 1000) + 600,
    nonce: "nonce-1",
    tid: TENANT,
    email: "martin@acme.example",
    preferred_username: "martin@acme.example",
    name: "Martin Lee Okoro",
    // Required now: Microsoft only asserts this when the address's domain is
    // one the tenant proved it owns, which is what stops a member of an
    // allowed tenant signing in as somebody else's address.
    xms_edov: true,
    ...overrides,
  };
}

function idToken(payload: object): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "RS256" })}.${b64(payload)}.signature-not-checked`;
}

function tokenResponse(payload: object): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ id_token: idToken(payload) }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
}

describe("evaluateEntraIdentity", () => {
  it("admits a member of an allowed tenant", () => {
    const decision = evaluateEntraIdentity(claims(), [TENANT]);
    expect(decision).toEqual({
      ok: true,
      email: "martin@acme.example",
      name: "Martin Lee Okoro",
      tenantId: TENANT,
      subject: "oid-1",
      tenantListed: true,
    });
  });

  it("refuses a tenant that is not on the allowlist", () => {
    const decision = evaluateEntraIdentity(
      claims({ tid: OTHER_TENANT, iss: `https://login.microsoftonline.com/${OTHER_TENANT}/v2.0` }),
      [TENANT],
    );
    expect(decision.ok).toBe(false);
    if (!decision.ok) expect(decision.reason).toBe("tenant_not_allowed");
  });

  it("with an empty allowlist, verifies the account but admits no tenant wholesale", () => {
    const decision = evaluateEntraIdentity(claims(), []);
    expect(decision).toMatchObject({ ok: true, email: "martin@acme.example", tenantListed: false });
  });

  it("with an empty allowlist, still refuses every unverified or foreign account", () => {
    expect(evaluateEntraIdentity(claims({ xms_edov: undefined }), []).ok).toBe(false);
    expect(evaluateEntraIdentity(claims({ acct: 1 }), []).ok).toBe(false);
    expect(evaluateEntraIdentity(claims({ iss: `https://login.microsoftonline.com/${OTHER_TENANT}/v2.0` }), []).ok).toBe(false);
  });

  // The one that matters: a token whose `tid` we allow but whose issuer names a
  // different directory is not a token Microsoft minted for our tenant.
  it("refuses when iss and tid disagree", () => {
    const decision = evaluateEntraIdentity(
      claims({ iss: `https://login.microsoftonline.com/${OTHER_TENANT}/v2.0` }),
      [TENANT],
    );
    expect(decision.ok).toBe(false);
    if (!decision.ok) expect(decision.detail).toContain("is not tenant");
  });

  it("refuses a B2B guest carrying our tenant id", () => {
    const byAcct = evaluateEntraIdentity(claims({ acct: 1 }), [TENANT]);
    expect(byAcct.ok).toBe(false);
    if (!byAcct.ok) expect(byAcct.detail).toContain("guest");

    const byIdp = evaluateEntraIdentity(
      claims({ idp: "https://sts.windows.net/somebody-elses-tenant/" }),
      [TENANT],
    );
    expect(byIdp.ok).toBe(false);
  });

  it("admits when idp is present but names our own issuer", () => {
    expect(evaluateEntraIdentity(claims({ idp: ISS }), [TENANT]).ok).toBe(true);
  });

  // The nOAuth guard. `users.email` is the account key, the `email` claim is a
  // mutable directory attribute, and xms_edov is Microsoft asserting the
  // address's domain belongs to the tenant that vouched for it.
  it("requires xms_edov, and refuses when it is absent rather than assuming it", () => {
    expect(evaluateEntraIdentity(claims({ xms_edov: true }), [TENANT]).ok).toBe(true);
    expect(evaluateEntraIdentity(claims({ xms_edov: false }), [TENANT]).ok).toBe(false);

    const absent = evaluateEntraIdentity(claims({ xms_edov: undefined }), [TENANT]);
    expect(absent.ok).toBe(false);
    if (!absent.ok) {
      expect(absent.reason).toBe("unverified_email");
      expect(absent.detail).toContain("optional claim");
    }
    // Not a truthy check — a string "true" is not Microsoft asserting anything.
    expect(evaluateEntraIdentity(claims({ xms_edov: "true" }), [TENANT]).ok).toBe(false);
  });

  it("refuses a member of an allowed tenant wearing somebody else's address", () => {
    // The attack the guard exists for: a real account in an allowed directory
    // whose `mail` attribute was pointed at an address the tenant does not own.
    // Entra will not assert xms_edov for it, so it never reaches
    // findOrCreateSsoUser and never matches the existing row.
    const stolen = evaluateEntraIdentity(
      claims({ email: "hugo@codefox.ai", preferred_username: "mallory@acme.example", xms_edov: undefined }),
      [TENANT],
    );
    expect(stolen.ok).toBe(false);
  });

  it("falls back to the UPN when the tenant publishes no mail attribute", () => {
    const decision = evaluateEntraIdentity(claims({ email: undefined }), [TENANT]);
    expect(decision.ok).toBe(true);
    if (decision.ok) expect(decision.email).toBe("martin@acme.example");
  });

  it("refuses a UPN that is not an address", () => {
    const decision = evaluateEntraIdentity(
      claims({ email: undefined, preferred_username: "martin" }),
      [TENANT],
    );
    expect(decision.ok).toBe(false);
    if (!decision.ok) expect(decision.reason).toBe("unverified_email");
  });

  it("refuses null claims", () => {
    expect(evaluateEntraIdentity(null, [TENANT]).ok).toBe(false);
  });
});

describe("exchangeEntraCode", () => {
  it("returns the claims when aud, exp and nonce all check out", async () => {
    const result = await exchangeEntraCode(config, "code-1", {
      verifier: "v",
      nonce: "nonce-1",
      fetchImpl: tokenResponse(claims()),
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.claims.tid).toBe(TENANT);
  });

  it("refuses a token minted for another client", async () => {
    const result = await exchangeEntraCode(config, "code-1", {
      verifier: "v",
      nonce: "nonce-1",
      fetchImpl: tokenResponse(claims({ aud: "someone-elses-client" })),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failure).toBe("claims_rejected");
  });

  it("accepts aud as a single-element array", async () => {
    const result = await exchangeEntraCode(config, "code-1", {
      verifier: "v",
      nonce: "nonce-1",
      fetchImpl: tokenResponse(claims({ aud: [config.clientId] })),
    });
    expect(result.ok).toBe(true);
  });

  it("refuses an expired token and one with no exp", async () => {
    const expired = await exchangeEntraCode(config, "code-1", {
      verifier: "v",
      nonce: "nonce-1",
      fetchImpl: tokenResponse(claims({ exp: Math.floor(Date.now() / 1000) - 3600 })),
    });
    expect(expired.ok).toBe(false);

    const missing = await exchangeEntraCode(config, "code-1", {
      verifier: "v",
      nonce: "nonce-1",
      fetchImpl: tokenResponse(claims({ exp: undefined })),
    });
    expect(missing.ok).toBe(false);
  });

  it("refuses a replayed token whose nonce belongs to another attempt", async () => {
    const result = await exchangeEntraCode(config, "code-1", {
      verifier: "v",
      nonce: "the-nonce-we-started-with",
      fetchImpl: tokenResponse(claims({ nonce: "a-different-attempt" })),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.detail).toContain("nonce");
  });

  it("reports a refused code distinctly from a network failure", async () => {
    const refused = await exchangeEntraCode(config, "stale", {
      verifier: "v",
      nonce: "n",
      fetchImpl: (async () =>
        new Response('{"error":"invalid_grant"}', { status: 400 })) as unknown as typeof fetch,
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.failure).toBe("code_rejected");

    const down = await exchangeEntraCode(config, "code-1", {
      verifier: "v",
      nonce: "n",
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch,
    });
    expect(down.ok).toBe(false);
    if (!down.ok) expect(down.failure).toBe("network_error");
  });

  it("never throws on a malformed token response", async () => {
    const notJson = await exchangeEntraCode(config, "code-1", {
      verifier: "v",
      nonce: "n",
      fetchImpl: (async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch,
    });
    expect(notJson.ok).toBe(false);
    if (!notJson.ok) expect(notJson.failure).toBe("malformed_token");

    const noToken = await exchangeEntraCode(config, "code-1", {
      verifier: "v",
      nonce: "n",
      fetchImpl: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch,
    });
    expect(noToken.ok).toBe(false);
  });
});

describe("the authorize request and its state cookie", () => {
  it("pins the tenant in the authority when exactly one is allowed", () => {
    const request = entraAuthorizeRequest(config);
    expect(request.url).toContain(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/authorize`);
    expect(request.url).not.toContain("/common/");
  });

  it("falls back to the organizations authority — never common — for several tenants", () => {
    const request = entraAuthorizeRequest({ ...config, allowedTenants: [TENANT, OTHER_TENANT] });
    expect(request.url).toContain(
      "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize",
    );
    expect(request.url).not.toContain("/common/");
  });

  it("carries PKCE and a fresh nonce, and never puts either in the URL as a secret", () => {
    const a = entraAuthorizeRequest(config);
    const b = entraAuthorizeRequest(config);
    expect(a.state).not.toBe(b.state);
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.verifier).not.toBe(b.verifier);
    expect(a.url).toContain("code_challenge_method=S256");
    // The verifier is the half that must not travel through the browser.
    expect(a.url).not.toContain(a.verifier);
  });

  it("round-trips the cookie and refuses anything that is not three strings", () => {
    const value = packEntraState({ state: "s", verifier: "v", nonce: "n" });
    expect(unpackEntraState(value)).toEqual({ state: "s", verifier: "v", nonce: "n" });
    expect(unpackEntraState(undefined)).toBeNull();
    expect(unpackEntraState("not json")).toBeNull();
    expect(unpackEntraState(JSON.stringify({ state: null, verifier: "v", nonce: "n" }))).toBeNull();
    expect(unpackEntraState(JSON.stringify({ state: "s", verifier: "v" }))).toBeNull();
    expect(unpackEntraState(JSON.stringify(["s", "v", "n"]))).toBeNull();
  });
});
