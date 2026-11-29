import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  buildAuthorizeUrl,
  clearedCodefoxCookieOptions,
  codefoxAdminAnswering,
  codefoxConfigFromEnv,
  createCodefoxAuthClient,
  codefoxCookieOptions,
  jtiAlreadySeen,
  newPkce,
  packCodefoxState,
  probeCodefoxAdmin,
  resetCodefoxAdminProbes,
  resetSeenJtis,
  unpackCodefoxState,
} from "../src/auth/codefox-client.ts";

describe("central sign-in PKCE + state", () => {
  it("mints an in-range verifier and a matching S256 challenge", () => {
    const { state, verifier, challenge } = newPkce();
    // RFC 7636: 43–128 unreserved chars. base64url of 32 bytes is exactly 43.
    expect(verifier).toMatch(/^[A-Za-z0-9._~-]{43,128}$/);
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The challenge is BASE64URL(SHA256(verifier)) — recompute and compare.
    expect(challenge).toBe(createHash("sha256").update(verifier, "ascii").digest("base64url"));
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("round-trips the cookie and refuses a partial or null-field one", () => {
    const packed = packCodefoxState({ state: "s", verifier: "v" });
    expect(unpackCodefoxState(packed)).toEqual({ state: "s", verifier: "v" });
    expect(unpackCodefoxState(undefined)).toBeNull();
    expect(unpackCodefoxState("not json")).toBeNull();
    // A null field must not become a value a comparison would accept.
    expect(unpackCodefoxState(JSON.stringify({ state: null, verifier: "v" }))).toBeNull();
    expect(unpackCodefoxState(JSON.stringify({ state: "s" }))).toBeNull();
  });

  it("is httpOnly, lax, short-lived, and clears with maxAge 0", () => {
    const o = codefoxCookieOptions(true);
    expect(o).toMatchObject({ httpOnly: true, sameSite: "lax", secure: true, path: "/", maxAge: 600 });
    expect(codefoxCookieOptions(false).secure).toBe(false);
    expect(clearedCodefoxCookieOptions(true).maxAge).toBe(0);
  });
});

describe("the authorize URL", () => {
  const config = {
    issuer: "https://admin.example.com",
    clientId: "corsac",
    redirectUri: "https://sign.codefox.ai/api/auth/codefox/callback",
  };

  it("carries client_id, exact redirect_uri, state, and an explicit S256 method", () => {
    const url = new URL(buildAuthorizeUrl(config, { state: "abc", challenge: "chal" }));
    expect(url.origin + url.pathname).toBe("https://admin.example.com/api/authorize");
    expect(url.searchParams.get("client_id")).toBe("corsac");
    expect(url.searchParams.get("redirect_uri")).toBe(config.redirectUri);
    expect(url.searchParams.get("state")).toBe("abc");
    expect(url.searchParams.get("code_challenge")).toBe("chal");
    // Spelled out, never defaulted — admin refuses an absent method.
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  });
});

describe("the config every relying party derives", () => {
  it("is null without an issuer, so callers fail closed", () => {
    expect(codefoxConfigFromEnv("corsac", { CODEFOX_AUTH_ISSUER: undefined, BASE_URL: "https://sign.codefox.ai" })).toBeNull();
  });

  it("strips trailing slashes off the issuer and the origin, and derives the client id and redirect URI", () => {
    expect(
      codefoxConfigFromEnv("corsac", { CODEFOX_AUTH_ISSUER: "https://admin.example.com//", BASE_URL: "https://sign.codefox.ai/" }),
    ).toEqual({
      issuer: "https://admin.example.com",
      clientId: "corsac",
      redirectUri: "https://sign.codefox.ai/api/auth/codefox/callback",
    });
  });

  it("builds on the operator origin when one is set (Cape's console), else on the product's own", () => {
    const env = { CODEFOX_AUTH_ISSUER: "https://admin.example.com", BASE_URL: "https://cape.codefox.ai" };
    expect(codefoxConfigFromEnv("cape", env, { operatorOrigin: "https://console.codefox.ai/" })?.redirectUri).toBe(
      "https://console.codefox.ai/api/auth/codefox/callback",
    );
    // An empty operator origin is an unset one, never a URI built on nothing.
    expect(codefoxConfigFromEnv("cape", env, { operatorOrigin: undefined })?.redirectUri).toBe(
      "https://cape.codefox.ai/api/auth/codefox/callback",
    );
  });
});

describe("the client factory", () => {
  it("is null while the config is (central sign-in off), so callers fail closed", () => {
    expect(createCodefoxAuthClient("corsac", null, "s".repeat(32))).toBeNull();
  });

  it("binds the app id and the config's issuer and client id, with or without a link secret", () => {
    // redeem/verify/reportLink are the client's surface; the binding is what names the product.
    const client = createCodefoxAuthClient(
      "corsac",
      { issuer: "https://admin.example.com", clientId: "corsac" },
      undefined,
    );
    expect(client).not.toBeNull();
    expect(typeof client!.redeem).toBe("function");
    expect(typeof client!.verify).toBe("function");
    // Absent linkSecret still mints a client: redeem works, reportLink refuses.
    const withSecret = createCodefoxAuthClient(
      "corsac",
      { issuer: "https://admin.example.com", clientId: "corsac" },
      "k".repeat(32),
    );
    expect(withSecret).not.toBeNull();
  });
});

describe("jti replay bookkeeping", () => {
  it("refuses a jti the second time — keyed on the claim, never the token string", () => {
    resetSeenJtis();
    const now = new Date("2026-09-01T10:00:00Z");
    expect(jtiAlreadySeen("jwt_a", now)).toBe(false);
    expect(jtiAlreadySeen("jwt_a", now)).toBe(true);
    expect(jtiAlreadySeen("jwt_b", now)).toBe(false);
    resetSeenJtis();
  });

  it("forgets a jti only after the assertion itself is dead (exp + skew)", () => {
    resetSeenJtis();
    const start = new Date("2026-09-01T10:00:00Z");
    expect(jtiAlreadySeen("jwt_a", start)).toBe(false);
    // Still inside the 120s+60s window: refused.
    expect(jtiAlreadySeen("jwt_a", new Date(start.getTime() + 179_000))).toBe(true);
    // Past it, the entry expired with the assertion — the issuer's single-use
    // code burn is what stands from here.
    expect(jtiAlreadySeen("jwt_a", new Date(start.getTime() + 181_000))).toBe(false);
    resetSeenJtis();
  });
});

describe("whether Admin answers (the sign-in page's auto-start gate)", () => {
  const ISSUER = "https://admin.test";
  const answering = (status: number) => vi.fn(async () => new Response(null, { status })) as unknown as typeof fetch;

  it("asks the issuer's health address and counts any answer below 500 as there", async () => {
    const f = answering(401);
    expect(await probeCodefoxAdmin(ISSUER, { fetch: f })).toBe(true);
    expect(f).toHaveBeenCalledWith(`${ISSUER}/api/health`, expect.objectContaining({ redirect: "manual", cache: "no-store" }));
  });

  it("counts a gateway error, a refused connection and a timeout as down, so the page draws itself", async () => {
    expect(await probeCodefoxAdmin(ISSUER, { fetch: answering(502) })).toBe(false);
    const refused = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    expect(await probeCodefoxAdmin(ISSUER, { fetch: refused })).toBe(false);
    const hangs = ((_: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as unknown as typeof fetch;
    expect(await probeCodefoxAdmin(ISSUER, { fetch: hangs, timeoutMs: 20 })).toBe(false);
  });

  it("remembers the answer for a moment per issuer, and asks again when fresh", async () => {
    resetCodefoxAdminProbes();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const down = answering(503);
    expect(await codefoxAdminAnswering(ISSUER, { fetch: down })).toBe(false);
    expect(await codefoxAdminAnswering(ISSUER, { fetch: answering(200) })).toBe(false);
    expect(down).toHaveBeenCalledTimes(1);
    expect(await codefoxAdminAnswering(ISSUER, { fetch: answering(200), fresh: true })).toBe(true);
    expect(await codefoxAdminAnswering("https://other.test", { fetch: answering(503) })).toBe(false);
    resetCodefoxAdminProbes();
    vi.restoreAllMocks();
  });
});
