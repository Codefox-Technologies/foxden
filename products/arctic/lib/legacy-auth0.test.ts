import { describe, expect, it } from "vitest";
import { legacyAuth0Configured, oidcConfigured, oidcProviderId, signInPolicy } from "./deployment";

/**
 * The Acme meet box was rolled to the OIDC image with its `.env` still on
 * AUTH_AUTH0_*, and nobody could sign in. Those keys keep the Auth0 door alive
 * (provider id `auth0`, the callback the Auth0 client has registered) until
 * the `.env` moves to AUTH_OIDC_*.
 */
describe("legacy AUTH_AUTH0_* keys", () => {
  const legacy = { AUTH_AUTH0_ID: "id", AUTH_AUTH0_SECRET: "s", AUTH_AUTH0_ISSUER: "https://auth.acme.ai" };

  it("draw the single sign-on door and sign in as the auth0 provider", () => {
    expect(legacyAuth0Configured(legacy)).toBe(true);
    expect(oidcConfigured(legacy)).toBe(true);
    expect(oidcProviderId(legacy)).toBe("auth0");
    expect(signInPolicy(legacy).oidc).toBe(true);
  });

  it("lose to AUTH_OIDC_ID when both are set", () => {
    const both = { ...legacy, AUTH_OIDC_ID: "acme-meet" };
    expect(legacyAuth0Configured(both)).toBe(false);
    expect(oidcProviderId(both)).toBe("oidc");
  });

  it("do nothing when absent or blank", () => {
    expect(legacyAuth0Configured({})).toBe(false);
    expect(legacyAuth0Configured({ AUTH_AUTH0_ID: "  " })).toBe(false);
    expect(oidcProviderId({ AUTH_OIDC_ID: "x" })).toBe("oidc");
  });
});
