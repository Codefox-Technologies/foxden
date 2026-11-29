import { describe, expect, it } from "vitest";
import {
  freeMailDomainIssue,
  freeMailDomainsIn,
  isFreeMailDomain,
  isAutoProvisionable,
  isDomainAllowed,
  parseExplicitOrgs,
  resolveOrgId,
  roleForEmail,
  type TenancyPolicy,
} from "../src/tenancy/domains.js";
import { ProvisionRefused, provisionOrRefuse, type TenancyStore } from "../src/tenancy/store.js";

const policy = (over: Partial<TenancyPolicy> = {}): TenancyPolicy => ({
  allowedDomains: ["codefox.ai"],
  adminEmails: [],
  ...over,
});

describe("isDomainAllowed", () => {
  it("allows any domain when no allowlist is configured", () => {
    expect(isDomainAllowed("a@anywhere.com", policy({ allowedDomains: [] }))).toBe(true);
  });
  it("enforces the allowlist when configured", () => {
    expect(isDomainAllowed("a@codefox.ai", policy())).toBe(true);
    expect(isDomainAllowed("a@evil.com", policy())).toBe(false);
  });
  it("rejects a non-address", () => {
    expect(isDomainAllowed("nope", policy({ allowedDomains: [] }))).toBe(false);
  });
});

describe("isAutoProvisionable", () => {
  it("never provisions freemail, even when allowlisted", () => {
    const p = policy({ allowedDomains: ["gmail.com"] });
    expect(isDomainAllowed("a@gmail.com", p)).toBe(true);
    expect(isAutoProvisionable("a@gmail.com", p)).toBe(false);
  });
  it("never provisions freemail in the no-allowlist fallback", () => {
    expect(isAutoProvisionable("a@gmail.com", policy({ allowedDomains: [] }))).toBe(false);
  });
  it("does not derive an org for an explicitly mapped domain", () => {
    const p = policy({ allowedDomains: ["acme.com"], explicitOrgs: { "acme.com": "org_acme_legacy" } });
    expect(isAutoProvisionable("a@acme.com", p)).toBe(false);
    expect(resolveOrgId("a@acme.com", p)).toBe("org_acme_legacy");
  });
});

describe("resolveOrgId", () => {
  it("derives for an allowed corporate domain", () => {
    expect(resolveOrgId("a@codefox.ai", policy())).toBe("org_codefox_ai");
  });
  it("returns null for freemail — needs an explicit invite, not a tenant guess", () => {
    expect(resolveOrgId("a@gmail.com", policy({ allowedDomains: [] }))).toBeNull();
  });
  it("returns null for a disallowed domain", () => {
    expect(resolveOrgId("a@evil.com", policy())).toBeNull();
  });
});

describe("roleForEmail", () => {
  it("matches admin emails case-insensitively", () => {
    const p = policy({ adminEmails: ["boss@codefox.ai"] });
    expect(roleForEmail("BOSS@codefox.ai", p)).toBe("admin");
    expect(roleForEmail("other@codefox.ai", p)).toBe("member");
  });
});

describe("parseExplicitOrgs", () => {
  it("parses domain=orgId pairs and skips malformed entries", () => {
    expect(parseExplicitOrgs("acme.com=org_acme, beta.io=org_beta, junk, =x, y=")).toEqual({
      "acme.com": "org_acme",
      "beta.io": "org_beta",
    });
  });
});

describe("free-mail domains", () => {
  it("knows one list, spelled with or without the @", () => {
    expect(isFreeMailDomain("gmail.com")).toBe(true);
    expect(isFreeMailDomain("@Outlook.com")).toBe(true);
    expect(isFreeMailDomain("acme.com")).toBe(false);
  });
  it("finds them in a comma-separated setting", () => {
    expect(freeMailDomainsIn(" acme.com, @gmail.com ,Yahoo.com")).toEqual(["gmail.com", "yahoo.com"]);
    expect(freeMailDomainsIn(undefined)).toEqual([]);
  });
  it("says which variable to fix, or nothing", () => {
    expect(freeMailDomainIssue("SIGNIN_ALLOWED_DOMAINS", "gmail.com")).toMatch(/^SIGNIN_ALLOWED_DOMAINS lists gmail\.com, a free-mail domain/);
    expect(freeMailDomainIssue("SIGNIN_ALLOWED_DOMAINS", "acme.com")).toBeNull();
  });
});

describe("provisionOrRefuse", () => {
  const input = {
    email: "mallory@foo-bar.test", name: null, image: null,
    orgId: "org_foo_bar_test", orgDomain: "foo-bar.test", orgName: "Foo Bar", role: "member" as const,
  };
  const storeThat = (provision: () => Promise<never>): TenancyStore => ({ getUserByEmail: async () => null, provision });

  it("answers null when the store refuses the person, so sign-in is denied and not a 500", async () => {
    const store = storeThat(async () => { throw new ProvisionRefused("org bound to another domain"); });
    expect(await provisionOrRefuse(store, input)).toBeNull();
  });

  it("still throws a store failure that is not a refusal", async () => {
    const store = storeThat(async () => { throw new Error("connection reset"); });
    await expect(provisionOrRefuse(store, input)).rejects.toThrow("connection reset");
  });

  it("returns the user the store provisioned", async () => {
    const user = { id: "u1", email: input.email, orgId: input.orgId, role: "member" as const };
    expect(await provisionOrRefuse({ getUserByEmail: async () => null, provision: async () => user }, input)).toBe(user);
  });
});
