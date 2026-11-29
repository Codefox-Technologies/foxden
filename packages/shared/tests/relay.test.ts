import { describe, expect, it } from "vitest";
import { relayAuthorizeUrl, relayForward, relayRedirectUri, relayTarget } from "../src/integrations/relay.ts";

const connected = { CODEFOX_AUTH_ISSUER: "https://admin.example.com", CODEFOX_AUTH_ORIGIN: "https://admin.example.com", FENNEC_ORIGIN: "https://crm.codefox.ai", CORSAC_ORIGIN: "https://sign.codefox.ai" };

describe("provider callback relay", () => {
  it("rides on Admin's own callback when connected and keeps the product's URI when alone", () => {
    expect(relayRedirectUri(connected, "fennec.google", "https://crm.codefox.ai/x")).toBe("https://admin.example.com/api/auth/google/callback");
    expect(relayRedirectUri(connected, "fennec.microsoft", "https://crm.codefox.ai/x")).toBe("https://admin.example.com/api/auth/entra/callback");
    expect(relayRedirectUri({}, "fennec.google", "https://crm.codefox.ai/x")).toBe("https://crm.codefox.ai/x");
  });

  it("wraps state only on a URL that returns to Admin, even where the product's own path is the same", () => {
    const viaAdmin = "https://accounts.google.com/o?redirect_uri=https%3A%2F%2Fadmin.example.com%2Fapi%2Fauth%2Fgoogle%2Fcallback&state=abc";
    expect(new URL(relayAuthorizeUrl(connected, "corsac.google", viaAdmin)).searchParams.get("state")).toBe("corsac.google~abc");
    const own = "https://accounts.google.com/o?redirect_uri=https%3A%2F%2Fsign.codefox.ai%2Fapi%2Fauth%2Fgoogle%2Fcallback&state=abc";
    expect(relayAuthorizeUrl(connected, "corsac.google", own)).toBe(own);
  });

  it("resolves a route from Admin's own configuration and strips the prefix", () => {
    expect(relayTarget(connected, "fennec.google~a.b~c")).toEqual({ url: "https://crm.codefox.ai/api/integrations/google/callback", state: "a.b~c" });
    const out = relayForward(connected, "https://admin.example.com/api/auth/google/callback?code=C&state=corsac.google~s");
    expect(out?.toString()).toBe("https://sign.codefox.ai/api/auth/google/callback?code=C&state=s");
    expect(relayForward(connected, "https://admin.example.com/api/auth/google/callback?code=C&state=plain")).toBeNull();
  });

  it("refuses unknown keys, missing origins and prototype names", () => {
    for (const bad of ["evil.com~x", "constructor~x", "~x", "nosep", null]) expect(relayTarget(connected, bad)).toBeNull();
    expect(relayTarget({}, "fennec.google~x")).toBeNull();
  });
});
