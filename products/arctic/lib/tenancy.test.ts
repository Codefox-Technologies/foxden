import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  authConfigured,
  defaultOrgId,
  explicitOrgs,
  orgIdForDomain,
  orgIdForEmailDomain,
} from "./tenancy";

/**
 * The two knobs this module reads that decide WHICH tenant a person is in and
 * WHETHER anyone is signed in at all. Both bit the Acme meet box: an OIDC-only
 * install read as "no SSO" here while `auth.config.ts` demanded a session, and
 * three Acme email domains had no way to be one org on the default sign-in path.
 */
const KEYS = [
  "AUTH_GOOGLE_ID",
  "AUTH_OIDC_ID",
  "AUTH_SECRET",
  "NEXTAUTH_SECRET",
  "ALLOWED_EMAIL_DOMAINS",
  "EXPLICIT_ORG_DOMAINS",
] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

function setEnv(env: Partial<Record<(typeof KEYS)[number], string>>) {
  for (const key of KEYS) {
    const value = env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

afterEach(() => setEnv({}));
afterAll(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("authConfigured", () => {
  it("is false with no provider at all", () => {
    setEnv({ AUTH_SECRET: "x" });
    expect(authConfigured()).toBe(false);
  });

  it("is true for Google with a secret", () => {
    setEnv({ AUTH_GOOGLE_ID: "g", AUTH_SECRET: "x" });
    expect(authConfigured()).toBe(true);
  });

  it("is true for OIDC alone with a secret — the Acme meet shape", () => {
    setEnv({ AUTH_OIDC_ID: "meet-client", AUTH_SECRET: "x" });
    expect(authConfigured()).toBe(true);
  });

  it("accepts the legacy NEXTAUTH_SECRET name", () => {
    setEnv({ AUTH_OIDC_ID: "meet-client", NEXTAUTH_SECRET: "x" });
    expect(authConfigured()).toBe(true);
  });

  it("is false for a provider with no secret to sign sessions with", () => {
    setEnv({ AUTH_OIDC_ID: "meet-client" });
    expect(authConfigured()).toBe(false);
    setEnv({ AUTH_GOOGLE_ID: "g" });
    expect(authConfigured()).toBe(false);
  });
});

describe("EXPLICIT_ORG_DOMAINS on the legacy path", () => {
  it("parses domain=org pairs, lowercased, ignoring malformed entries", () => {
    setEnv({
      EXPLICIT_ORG_DOMAINS:
        " acme.ky=org_acme_com , codefox.ai=org_acme_com, nonsense, =org_x, y= ",
    });
    expect(explicitOrgs()).toEqual({
      "acme.ky": "org_acme_com",
      "codefox.ai": "org_acme_com",
    });
  });

  it("maps a listed domain and derives the rest", () => {
    setEnv({ EXPLICIT_ORG_DOMAINS: "acme.ky=org_acme_com" });
    expect(orgIdForEmailDomain("acme.ky")).toBe("org_acme_com");
    expect(orgIdForEmailDomain("acme.ky")).toBe("org_acme_com");
    expect(orgIdForEmailDomain("acme.com")).toBe(orgIdForDomain("acme.com"));
    expect(orgIdForEmailDomain("acme.com")).toBe("org_acme_com");
  });

  it("is a no-op when unset", () => {
    setEnv({});
    expect(explicitOrgs()).toEqual({});
    expect(orgIdForEmailDomain("acmegroup.com")).toBe(
      "org_acmegroup_com",
    );
  });

  it("moves the default org with the first allowed domain's mapping", () => {
    setEnv({
      ALLOWED_EMAIL_DOMAINS: "acme.ky,acme.com",
      EXPLICIT_ORG_DOMAINS: "acme.ky=org_acme_com",
    });
    expect(defaultOrgId()).toBe("org_acme_com");
    setEnv({ ALLOWED_EMAIL_DOMAINS: "acme.ky,acme.com" });
    expect(defaultOrgId()).toBe("org_acme_ky");
  });
});
