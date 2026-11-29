import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Microsoft callback's own gates — everything before it asks who this is.
 * Each refusal is a named attack; the resolution that follows (`finishSsoSignIn`
 * over `resolveSsoIdentity`) is exercised against a real database in
 * tests/integration/signin-sso.test.ts. Microsoft's token endpoint is a stubbed
 * `fetch`: no unit test reaches the network (tests/no-network.ts).
 */

const ORIGIN = "https://admin.example.com";
const TENANT = "11111111-2222-3333-4444-555555555555";
const OTHER_TENANT = "99999999-8888-7777-6666-555555555555";
const CONFIG = {
  clientId: "client-abc",
  clientSecret: "secret-xyz",
  redirectUri: `${ORIGIN}/api/auth/entra/callback`,
  allowedTenants: [TENANT],
};

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    delete: (name: string) => void jar.delete(name),
  }),
}));
vi.mock("@/config/env", () => ({
  env: () => ({ APP_ORIGIN: ORIGIN }),
  entraConfig: () => CONFIG,
}));
let microsoftShown = true;
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/modules/signin/doors", () => ({
  providerOpen: async (_db: unknown, provider: string) => provider === "entra" && microsoftShown,
}));
const finishSsoSignIn = vi.fn(async (..._args: unknown[]) => new Response(null, { status: 307 }));
vi.mock("@/lib/sso-callback", () => ({
  finishSsoSignIn: (...args: unknown[]) => finishSsoSignIn(...args),
}));

const finishPhotoImport = vi.fn(async (..._args: unknown[]) => new Response(null, { status: 307 }));
vi.mock("@/lib/photo-import", () => ({
  PHOTO_SCOPES: ["User.Read"],
  finishPhotoImport: (...args: unknown[]) => finishPhotoImport(...args),
}));

const { GET } = await import("./route");
const { OAUTH_COOKIE, packOauthState } = await import("@/lib/oauth-cookie");

const STATE = "state-1";
const NONCE = "nonce-1";

function idToken(overrides: Record<string, unknown> = {}): string {
  const claims = {
    iss: `https://login.microsoftonline.com/${TENANT}/v2.0`,
    aud: CONFIG.clientId,
    sub: "pairwise-sub",
    oid: "oid-1",
    exp: Math.floor(Date.now() / 1000) + 600,
    nonce: NONCE,
    tid: TENANT,
    email: " Matthew@Acme.Example ",
    name: "Matthew",
    xms_edov: true,
    ...overrides,
  };
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
  return `${part({ alg: "RS256" })}.${part(claims)}.sig`;
}

let tokenCalls = 0;
function microsoftReturns(token: string) {
  vi.stubGlobal("fetch", async () => {
    tokenCalls++;
    return new Response(JSON.stringify({ id_token: token }), { status: 200 });
  });
}

function callback(query: string) {
  return GET(new Request(`${ORIGIN}/api/auth/entra/callback?${query}`));
}

beforeEach(() => {
  jar.clear();
  jar.set(OAUTH_COOKIE, packOauthState({ state: STATE, nonce: NONCE, verifier: "verifier-1", next: null }));
  finishSsoSignIn.mockClear();
  finishPhotoImport.mockClear();
  tokenCalls = 0;
  microsoftShown = true;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("the Owner's switch", () => {
  it("refuses a Microsoft sign-in the Owner switched off, before the code is spent, whatever the cookie says", async () => {
    microsoftShown = false;
    microsoftReturns(idToken());
    const res = await callback(`state=${STATE}&code=good`);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/signin?error=not_configured`);
    expect(tokenCalls).toBe(0);
    expect(finishSsoSignIn).not.toHaveBeenCalled();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the Microsoft sign-in callback", () => {
  it("admits a member of an allowed tenant, keyed on the Entra oid with the address normalized", async () => {
    microsoftReturns(idToken());
    await callback(`state=${STATE}&code=c`);

    expect(finishSsoSignIn).toHaveBeenCalledOnce();
    const [, identity, next] = finishSsoSignIn.mock.calls[0]!;
    expect(identity).toEqual({
      provider: "entra",
      subject: "oid-1",
      email: "matthew@acme.example",
      name: "Matthew",
      picture: null,
    });
    expect(next).toBeNull();
    expect(jar.has(OAUTH_COOKIE)).toBe(false);
  });

  it("refuses a login-CSRF: a state that is not the one this browser started", async () => {
    microsoftReturns(idToken());
    const res = await callback("state=attacker-state&code=c");

    expect(res.headers.get("location")).toBe(`${ORIGIN}/signin?error=state_mismatch`);
    expect(tokenCalls).toBe(0);
    expect(finishSsoSignIn).not.toHaveBeenCalled();
    // Burned even on refusal, so the state cannot be replayed into a second callback.
    expect(jar.has(OAUTH_COOKIE)).toBe(false);
  });

  it("refuses a callback with no cookie at all rather than treating it as stateless", async () => {
    jar.clear();
    microsoftReturns(idToken());
    const res = await callback(`state=${STATE}&code=c`);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/signin?error=state_mismatch`);
    expect(finishSsoSignIn).not.toHaveBeenCalled();
  });

  it("refuses a Google-started cookie (no PKCE verifier) on the Microsoft callback", async () => {
    jar.set(OAUTH_COOKIE, packOauthState({ state: STATE, nonce: NONCE, next: null }));
    microsoftReturns(idToken());
    const res = await callback(`state=${STATE}&code=c`);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/signin?error=state_mismatch`);
    expect(tokenCalls).toBe(0);
  });

  it("refuses a tenant that is not on the allowlist", async () => {
    microsoftReturns(
      idToken({ tid: OTHER_TENANT, iss: `https://login.microsoftonline.com/${OTHER_TENANT}/v2.0` }),
    );
    const res = await callback(`state=${STATE}&code=c`);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/signin?error=microsoft_refused`);
    expect(finishSsoSignIn).not.toHaveBeenCalled();
  });

  it("refuses a B2B guest, who carries our tid while belonging to another directory", async () => {
    microsoftReturns(idToken({ acct: 1 }));
    const res = await callback(`state=${STATE}&code=c`);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/signin?error=microsoft_refused`);
    expect(finishSsoSignIn).not.toHaveBeenCalled();
  });

  it("refuses nOAuth: an address whose domain the tenant has not verified (no xms_edov)", async () => {
    microsoftReturns(idToken({ xms_edov: undefined }));
    const res = await callback(`state=${STATE}&code=c`);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/signin?error=microsoft_refused`);
    expect(finishSsoSignIn).not.toHaveBeenCalled();
  });

  it("refuses a replayed ID token minted for another sign-in attempt (nonce)", async () => {
    microsoftReturns(idToken({ nonce: "someone-elses-nonce" }));
    const res = await callback(`state=${STATE}&code=c`);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/signin?error=claims_rejected`);
    expect(finishSsoSignIn).not.toHaveBeenCalled();
  });

  it("carries a validated `next` through to the resolution", async () => {
    jar.set(
      OAUTH_COOKIE,
      packOauthState({ state: STATE, nonce: NONCE, verifier: "v", next: "/api/authorize?client_id=x" }),
    );
    microsoftReturns(idToken());
    await callback(`state=${STATE}&code=c`);
    expect(finishSsoSignIn.mock.calls[0]![2]).toBe("/api/authorize?client_id=x");
  });
});

describe("the profile photo import through the same callback", () => {
  it("imports with the Graph token and signs nobody in, whatever tenant the account is in", async () => {
    jar.set(OAUTH_COOKIE, packOauthState({ state: STATE, nonce: NONCE, verifier: "verifier-1", next: "/profile", purpose: "photo", identityId: "idn_1" }));
    let asked = "";
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      asked = String(init.body);
      return new Response(JSON.stringify({ id_token: idToken({ tid: OTHER_TENANT, iss: `https://login.microsoftonline.com/${OTHER_TENANT}/v2.0` }), access_token: "graph-token" }), { status: 200 });
    });
    await callback(`state=${STATE}&code=c`);

    expect(new URLSearchParams(asked).get("scope")).toBe("openid email profile User.Read");
    expect(finishSsoSignIn).not.toHaveBeenCalled();
    expect(finishPhotoImport).toHaveBeenCalledOnce();
    expect(finishPhotoImport.mock.calls[0]![1]).toEqual({ microsoftToken: "graph-token" });
  });

  it("attack: a sign-in never asks Microsoft for Graph, and never takes the import path", async () => {
    let asked = "";
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      asked = String(init.body);
      return new Response(JSON.stringify({ id_token: idToken(), access_token: "graph-token" }), { status: 200 });
    });
    await callback(`state=${STATE}&code=c`);
    expect(new URLSearchParams(asked).get("scope")).toBe("openid email profile");
    expect(finishPhotoImport).not.toHaveBeenCalled();
    expect(finishSsoSignIn).toHaveBeenCalledOnce();
  });

  it("a cancelled import goes back to the profile page, not to sign-in", async () => {
    jar.set(OAUTH_COOKIE, packOauthState({ state: STATE, nonce: NONCE, verifier: "verifier-1", next: "/profile", purpose: "photo", identityId: "idn_1" }));
    const res = await callback("error=access_denied");
    expect(res.headers.get("location")).toBe(`${ORIGIN}/profile?photo=cancelled`);
  });
});
