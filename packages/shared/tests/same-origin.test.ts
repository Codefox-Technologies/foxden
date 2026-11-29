import { describe, expect, it } from "vitest";
import { isSameOrigin } from "../src/auth/same-origin.ts";

/**
 * What this prevents: **cross-site form submission against the cookie-setting
 * auth routes** (login-CSRF / session fixation). SameSite=Lax keeps the
 * victim's own cookie off a cross-site POST but does nothing to stop an
 * attacker's page posting credentials that plant a Set-Cookie, signing the
 * victim into the attacker's account.
 */

const BASE = "https://operator.example";

describe("isSameOrigin", () => {
  for (const policy of ["allow", "fetch-metadata"] as const) {
    describe(`missing-origin policy: ${policy}`, () => {
      it("accepts a matching Origin", () => {
        expect(isSameOrigin({ origin: BASE }, BASE, policy)).toBe(true);
      });

      it("rejects a foreign Origin — the attack", () => {
        expect(isSameOrigin({ origin: "https://attacker.example" }, BASE, policy)).toBe(false);
      });

      it("rejects an unparseable Origin rather than falling open", () => {
        expect(isSameOrigin({ origin: "not a url" }, BASE, policy)).toBe(false);
      });

      it("rejects a look-alike host and a scheme downgrade", () => {
        expect(isSameOrigin({ origin: "https://operator.example.evil.co" }, BASE, policy)).toBe(false);
        expect(isSameOrigin({ origin: "http://operator.example" }, BASE, policy)).toBe(false);
      });
    });
  }

  describe("policy 'allow' (Corsac)", () => {
    it("accepts an absent Origin — same-origin GET→form posts and non-browser callers omit it", () => {
      expect(isSameOrigin({ origin: null }, BASE, "allow")).toBe(true);
    });

    it("still rejects the opaque origin 'null', which is not an absent header", () => {
      expect(isSameOrigin({ origin: "null" }, BASE, "allow")).toBe(false);
    });

    it("ignores Fetch Metadata entirely", () => {
      expect(isSameOrigin({ origin: null, secFetchSite: "cross-site" }, BASE, "allow")).toBe(true);
    });
  });

  describe("policy 'fetch-metadata' (Pampas)", () => {
    it("accepts an absent or opaque Origin only on same-origin metadata", () => {
      expect(isSameOrigin({ origin: null, secFetchSite: "same-origin" }, BASE, "fetch-metadata")).toBe(true);
      expect(isSameOrigin({ origin: "null", secFetchSite: "same-origin" }, BASE, "fetch-metadata")).toBe(true);
    });

    it("accepts a user-initiated navigation", () => {
      expect(isSameOrigin({ origin: "null", secFetchSite: "none" }, BASE, "fetch-metadata")).toBe(true);
    });

    it("rejects a missing Origin with cross-site or absent metadata", () => {
      expect(isSameOrigin({ origin: null }, BASE, "fetch-metadata")).toBe(false);
      expect(isSameOrigin({ origin: "null", secFetchSite: "cross-site" }, BASE, "fetch-metadata")).toBe(false);
    });
  });
});
