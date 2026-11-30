import { describe, expect, it, vi } from "vitest";

vi.mock("@/config/env", () => ({ env: () => ({ APP_ORIGIN: "https://admin.acme.io" }) }));

const { oauthCookieOptions, packOauthState, unpackOauthState } = await import("./oauth-cookie");

/**
 * The console's one sign-in cookie, now over the suite's `unpackState` and
 * `safeReturnPath`. The IdP leg parks `/api/authorize?…` here while the person
 * signs in, so that exact shape must survive the round trip.
 */
describe("oauth cookie", () => {
  it("round-trips the IdP's authorize return path untouched", () => {
    const next =
      "/api/authorize?client_id=fennec&redirect_uri=https%3A%2F%2Fcrm.acme.io%2Fapi%2Fauth%2Fcodefox%2Fcallback&state=s&code_challenge=c&code_challenge_method=S256";
    const raw = packOauthState({ state: "st", nonce: "no", verifier: "ve", next });
    expect(unpackOauthState(raw)).toEqual({ state: "st", nonce: "no", verifier: "ve", next });
  });

  it("drops an off-origin next rather than refusing the sign-in", () => {
    for (const next of ["//evil.example", "/\\evil.example", "https://evil.example", "/\t/evil.example"]) {
      expect(unpackOauthState(JSON.stringify({ state: "s", nonce: "n", next }))?.next).toBeNull();
    }
  });

  it("refuses a missing state or nonce, and a present-but-empty verifier", () => {
    expect(unpackOauthState(JSON.stringify({ state: null, nonce: "n", next: null }))).toBeNull();
    expect(unpackOauthState(JSON.stringify({ state: "s", next: null }))).toBeNull();
    expect(unpackOauthState(JSON.stringify({ state: "s", nonce: "n", verifier: "", next: null }))).toBeNull();
    expect(unpackOauthState("not json")).toBeNull();
    expect(unpackOauthState(undefined)).toBeNull();
  });

  it("is lax, httpOnly and secure on an https origin", () => {
    expect(oauthCookieOptions()).toMatchObject({ httpOnly: true, sameSite: "lax", secure: true, path: "/", maxAge: 600 });
  });
});

describe("the invitation a sign-in started from", () => {
  it("round-trips an invitation token, and drops anything not shaped like one", () => {
    expect(unpackOauthState(packOauthState({ state: "s", nonce: "n", next: null, invite: "Ab-_9" }))?.invite).toBe("Ab-_9");
    for (const invite of ["", "../x", "a b", 7, "x".repeat(129)]) {
      expect(unpackOauthState(JSON.stringify({ state: "s", nonce: "n", next: null, invite }))).not.toHaveProperty("invite");
    }
  });
});

describe("the photo import's purpose", () => {
  it("round-trips a photo import with whose photo it is", () => {
    const raw = packOauthState({ state: "s", nonce: "n", next: "/profile", purpose: "photo", identityId: "idn_1" });
    expect(unpackOauthState(raw)).toMatchObject({ purpose: "photo", identityId: "idn_1" });
  });

  it("attack: a cookie that claims another purpose, or a photo import for nobody, is refused whole", () => {
    expect(unpackOauthState(JSON.stringify({ state: "s", nonce: "n", next: null, purpose: "admin" }))).toBeNull();
    expect(unpackOauthState(JSON.stringify({ state: "s", nonce: "n", next: null, purpose: "photo" }))).toBeNull();
  });
});
