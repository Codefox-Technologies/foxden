import { describe, expect, it } from "vitest";
import type { OidcIdentity } from "../src/auth/oidc.ts";
import { evaluateSsoIdentity } from "../src/auth/sso.ts";

const identity = (over: Partial<OidcIdentity> = {}): OidcIdentity => ({
  provider: "google",
  subject: "sub-1",
  email: "ty@codefox.ai",
  emailVerified: true,
  name: "Marco",
  picture: null,
  hostedDomain: "codefox.ai",
  ...over,
});

describe("evaluateSsoIdentity", () => {
  it("admits a verified Workspace account on an allowed domain", () => {
    expect(evaluateSsoIdentity(identity(), ["codefox.ai"]))
      .toEqual({ ok: true, email: "ty@codefox.ai", name: "Marco" });
  });
  it("refuses an unverified address before looking at the domain", () => {
    expect(evaluateSsoIdentity(identity({ emailVerified: false }), ["codefox.ai"]))
      .toEqual({ ok: false, reason: "unverified_email" });
  });
  it("refuses a domain outside the allowlist", () => {
    expect(evaluateSsoIdentity(identity({ email: "x@example.com", hostedDomain: "example.com" }), ["codefox.ai"]))
      .toEqual({ ok: false, reason: "domain_not_allowed" });
  });
  it("prefers hd over the address, and refuses when they disagree", () => {
    // A consumer account on a custom address has no hd; only hd proves
    // Workspace membership, so a mismatch is refused even though the suffix
    // would have passed.
    expect(evaluateSsoIdentity(identity({ email: "a@codefox.ai", hostedDomain: "evil.example" }), ["codefox.ai"]))
      .toEqual({ ok: false, reason: "domain_not_allowed" });
    expect(evaluateSsoIdentity(identity({ email: "a@codefox.ai", hostedDomain: null }), ["codefox.ai"]))
      .toEqual({ ok: true, email: "a@codefox.ai", name: "Marco" });
  });
  it("never admits a free-mail domain by domain, even when it is listed", () => {
    // What `foxden init` once wrote for an owner@gmail.com install.
    expect(evaluateSsoIdentity(identity({ email: "someone@gmail.com", hostedDomain: null }), ["gmail.com"]))
      .toEqual({ ok: false, reason: "domain_not_allowed" });
    expect(evaluateSsoIdentity(identity({ email: "a@codefox.ai", hostedDomain: null }), ["gmail.com", "codefox.ai"]).ok)
      .toBe(true);
  });
  it("matches the domain case-insensitively", () => {
    expect(evaluateSsoIdentity(identity({ email: "A@Codefox.AI", hostedDomain: "Codefox.AI" }), ["codefox.ai"]).ok)
      .toBe(true);
  });
  it("refuses an address with no domain at all", () => {
    expect(evaluateSsoIdentity(identity({ email: "nodomain", hostedDomain: null }), ["codefox.ai"]))
      .toEqual({ ok: false, reason: "domain_not_allowed" });
  });
});
