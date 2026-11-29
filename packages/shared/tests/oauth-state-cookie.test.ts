import { describe, expect, it } from "vitest";
import { oauthCookieOptions, packOauthState, unpackOauthState } from "../src/auth/oauth-state-cookie.ts";

describe("the oauth state cookie", () => {
  it("round-trips state and nonce", () => {
    expect(unpackOauthState(packOauthState({ state: "s", nonce: "n" }))).toEqual({ state: "s", nonce: "n" });
  });

  it("refuses a partial or wrong-typed cookie rather than yielding nulls", () => {
    // `{"state":null}` must not produce a state of null: statesMatch(null,null)
    // is exactly the comparison that must never succeed.
    for (const raw of [
      undefined,
      "",
      "not json",
      "null",
      '"a string"',
      "{}",
      '{"state":"s"}',
      '{"nonce":"n"}',
      '{"state":null,"nonce":"n"}',
      '{"state":null,"nonce":null}',
      '{"state":"","nonce":"n"}',
      '{"state":"","nonce":""}',
      '{"state":1,"nonce":2}',
    ]) {
      expect(unpackOauthState(raw), String(raw)).toBeNull();
    }
  });

  it("is httpOnly, lax and short-lived", () => {
    const o = oauthCookieOptions(true);
    expect(o.httpOnly).toBe(true);
    // Lax is required, not preferred: the callback is a cross-site top-level
    // GET from accounts.google.com and Strict would withhold the cookie on
    // precisely the request that reads it.
    expect(o.sameSite).toBe("lax");
    expect(o.secure).toBe(true);
    expect(o.maxAge).toBe(600);
  });
});
