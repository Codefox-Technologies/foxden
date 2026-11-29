import { describe, expect, it } from "vitest";
import { hasFederatedSignIn, signInMethods } from "../src/auth/sign-in-methods.ts";

describe("signInMethods", () => {
  it("under Codefox, direct Google/Microsoft go dark — no second way in that skips admin's grant check", () => {
    const m = signInMethods({ codefox: true, google: true, entra: true, otherDirect: true, password: true });
    expect(m).toEqual({ codefox: true, google: false, entra: false, otherDirect: false, password: true });
  });

  it("standalone keeps every door the operator configured", () => {
    expect(signInMethods({ codefox: false, google: true, entra: true, password: false }))
      .toEqual({ codefox: false, google: true, entra: true, otherDirect: false, password: false });
  });

  it("the rollback lever keeps direct providers beside Codefox", () => {
    expect(signInMethods({ codefox: true, google: true, keepDirectProviders: true }).google).toBe(true);
  });

  it("an unconfigured provider is never drawn", () => {
    const m = signInMethods({ codefox: false });
    expect(hasFederatedSignIn(m)).toBe(false);
    expect(m.password).toBe(false);
  });
});
