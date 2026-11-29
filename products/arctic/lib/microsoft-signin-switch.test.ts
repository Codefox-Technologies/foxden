import { describe, expect, it } from "vitest";
import { entraConfigured, entraSignIn, signInPolicy } from "./deployment";

describe("AUTH_MICROSOFT_SIGNIN", () => {
  // A company's own Meet box: its own OIDC door, and a Microsoft pair the calendar reads.
  const box = {
    AUTH_OIDC_ID: "acme-meet",
    AUTH_OIDC_ISSUER: "https://id.acme.example",
    AUTH_MICROSOFT_ID: "calendar-client",
    AUTH_MICROSOFT_SECRET: "calendar-secret",
  };

  it("leaves the Microsoft door on while unset", () => {
    expect(entraConfigured(box)).toBe(true);
    expect(signInPolicy(box)).toMatchObject({ entra: true, oidc: true });
  });

  it("shuts the door for the literal off, and keeps the OIDC door", () => {
    for (const value of ["off", " OFF "]) {
      const env = { ...box, AUTH_MICROSOFT_SIGNIN: value };
      expect(entraSignIn(env)).toBeNull();
      expect(signInPolicy(env)).toMatchObject({ entra: false, oidc: true });
    }
  });

  it("reads anything else as unset, so a typo cannot hide a door by accident", () => {
    for (const value of ["", "no", "false", "disabled"]) {
      expect(entraConfigured({ ...box, AUTH_MICROSOFT_SIGNIN: value })).toBe(true);
    }
  });
});
