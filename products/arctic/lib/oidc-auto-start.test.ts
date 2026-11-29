import { describe, expect, it } from "vitest";
import { oidcAutoStart } from "./deployment";

describe("oidcAutoStart", () => {
  const door = { AUTH_OIDC_ID: "acme-meet", AUTH_OIDC_ISSUER: "https://id.acme.example" };

  it("is on only for the literal on, with an OIDC door", () => {
    expect(oidcAutoStart({ ...door, AUTH_OIDC_AUTO_START: "on" })).toBe(true);
    expect(oidcAutoStart({ ...door, AUTH_OIDC_AUTO_START: " ON " })).toBe(true);
  });

  it("is off when unset or anything else", () => {
    expect(oidcAutoStart(door)).toBe(false);
    expect(oidcAutoStart({ ...door, AUTH_OIDC_AUTO_START: "true" })).toBe(false);
    expect(oidcAutoStart({ ...door, AUTH_OIDC_AUTO_START: "1" })).toBe(false);
  });

  it("is off with no OIDC door to start", () => {
    expect(oidcAutoStart({ AUTH_OIDC_AUTO_START: "on" })).toBe(false);
  });

  it("starts the legacy Auth0 door too, which is the same button", () => {
    expect(oidcAutoStart({ AUTH_AUTH0_ID: "x", AUTH_OIDC_AUTO_START: "on" })).toBe(true);
  });
});
