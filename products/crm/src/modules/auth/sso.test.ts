import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IdTokenClaims } from "@/modules/integrations/google/oauth";
import { evaluateSsoIdentity } from "@codefox/shared/auth/sso.ts";
import { allowedEmailDomains } from "@/config/env";
import { entraKnownOnly, googleOwnsAddress, oidcIdentity } from "./sso";

/** What the Google callback runs: the shared decision over Fennec's claims and
 *  Fennec's own domain list (blank is empty, FNC-95). */
const evaluate = (c: IdTokenClaims) => evaluateSsoIdentity(oidcIdentity(c), allowedEmailDomains());

function claims(over: Partial<IdTokenClaims> = {}): IdTokenClaims {
  return {
    email: "zoltan@codefox.ai",
    emailVerified: true,
    hd: "codefox.ai",
    name: "Zoltan",
    sub: "108234567890123456789",
    ...over,
  };
}

describe("evaluateSsoIdentity over Fennec's Google claims", () => {
  // The real `allowedEmailDomains()`, not a mock: it reads the variable itself,
  // so the blank case below fails if a codefox.ai fallback ever comes back.
  beforeEach(() => {
    vi.stubEnv("ALLOWED_EMAIL_DOMAINS", "codefox.ai");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("admits a verified Workspace account on an allowed domain", () => {
    const d = evaluate(claims());
    expect(d).toEqual({ ok: true, email: "zoltan@codefox.ai", name: "Zoltan" });
  });

  it("still admits production's address on its domain when Google sends no hd", () => {
    // codefox.ai is a Workspace domain, not public mail, so dropping public
    // mail domains from the list changes nothing for it.
    const d = evaluate(claims({ hd: null }));
    expect(d).toEqual({ ok: true, email: "zoltan@codefox.ai", name: "Zoltan" });
  });

  it("refuses a consumer account even when its public mail domain is listed", () => {
    // What `foxden init` wrote for an owner@gmail.com admin. Listing gmail.com
    // used to admit every verified Gmail account in the world as a member;
    // such an address now gets in only if the instance knows it.
    vi.stubEnv("ALLOWED_EMAIL_DOMAINS", "gmail.com");
    const d = evaluate(claims({ email: "someone@gmail.com", hd: null }));
    expect(d).toEqual({ ok: false, reason: "domain_not_allowed" });
  });

  it("refuses an unverified email even on an allowed domain", () => {
    expect(evaluate(claims({ emailVerified: false }))).toEqual({
      ok: false,
      reason: "unverified_email",
    });
  });

  it("refuses an outside domain", () => {
    const d = evaluate(claims({ email: "someone@evil.com", hd: "evil.com" }));
    expect(d).toEqual({ ok: false, reason: "domain_not_allowed" });
  });

  it("refuses a consumer account with no hosted domain", () => {
    // A personal Gmail can't be a Workspace member, so hd is absent and the
    // address itself must carry the allowed domain — @gmail.com does not.
    const d = evaluate(claims({ email: "someone@gmail.com", hd: null }));
    expect(d).toEqual({ ok: false, reason: "domain_not_allowed" });
  });

  it("refuses when the hosted domain contradicts the address", () => {
    // The spoofing case the hd check exists for: an account whose address
    // reads as ours while the Workspace it belongs to is someone else's.
    const d = evaluate(claims({ email: "zoltan@codefox.ai", hd: "attacker.com" }));
    expect(d).toEqual({ ok: false, reason: "domain_not_allowed" });
  });

  it("refuses an allowed hd carrying a foreign address", () => {
    const d = evaluate(claims({ email: "mallory@evil.com", hd: "codefox.ai" }));
    expect(d).toEqual({ ok: false, reason: "domain_not_allowed" });
  });

  it("refuses everyone on an instance that names no domain", () => {
    // Blank ALLOWED_EMAIL_DOMAINS is an empty list in Fennec (config/env.ts),
    // not the vendor's codefox.ai: on a client's box, a Codefox account is a
    // stranger.
    vi.stubEnv("ALLOWED_EMAIL_DOMAINS", "");
    expect(evaluate(claims())).toEqual({ ok: false, reason: "domain_not_allowed" });
    expect(evaluate(claims({ email: "ceo@acme.com", hd: "acme.com" }))).toEqual({
      ok: false,
      reason: "domain_not_allowed",
    });
  });

  it("admits the client's own domain once it is configured", () => {
    vi.stubEnv("ALLOWED_EMAIL_DOMAINS", "acme.com");
    expect(evaluate(claims({ email: "ceo@acme.com", hd: "acme.com" }))).toEqual({
      ok: true,
      email: "ceo@acme.com",
      name: "Zoltan",
    });
    expect(evaluate(claims())).toEqual({ ok: false, reason: "domain_not_allowed" });
  });

  it("honours a multi-domain allowlist", () => {
    vi.stubEnv("ALLOWED_EMAIL_DOMAINS", "codefox.ai,codefox.dev");
    const d = evaluate(claims({ email: "a@codefox.dev", hd: "codefox.dev" }));
    expect(d).toEqual({ ok: true, email: "a@codefox.dev", name: "Zoltan" });
  });

  it("passes a null name through rather than inventing one", () => {
    const d = evaluate(claims({ name: null }));
    expect(d).toEqual({ ok: true, email: "zoltan@codefox.ai", name: null });
  });
});

describe("googleOwnsAddress", () => {
  const claims = (email: string, hd: string | null = null): IdTokenClaims => ({
    sub: "1",
    email,
    emailVerified: true,
    name: null,
    hd,
  });

  it("answers for Workspace accounts and Gmail", () => {
    expect(googleOwnsAddress(claims("rep@acme.test", "acme.test"))).toBe(true);
    // A Workspace's secondary domain is one its admin verified too.
    expect(googleOwnsAddress(claims("rep@acme.co.uk", "acme.test"))).toBe(true);
    expect(googleOwnsAddress(claims("someone@gmail.com"))).toBe(true);
    expect(googleOwnsAddress(claims("Someone@GoogleMail.com"))).toBe(true);
  });

  it("does not answer for a consumer Google account on anybody else's address", () => {
    // A personal Google account opened on a work address: Google checked the
    // mailbox once, years ago, and the holder may have left since.
    expect(googleOwnsAddress(claims("bob@contoso.test"))).toBe(false);
    expect(googleOwnsAddress(claims("someone@outlook.com"))).toBe(false);
    expect(googleOwnsAddress(null)).toBe(false);
  });
});

describe("entraKnownOnly", () => {
  const who = { email: "x@stranger.example", name: "X" };

  it("admits a person of a listed tenant as before", () => {
    expect(entraKnownOnly({ ...who, tenantListed: true }, [])).toBe(false);
  });

  it("lets an unlisted tenant's address in by domain when the domain is allowed", () => {
    expect(entraKnownOnly({ email: "a@codefox.ai", name: null, tenantListed: false }, ["codefox.ai"])).toBe(false);
  });

  it("makes nobody new of a stranger's own tenant (blank or other domains)", () => {
    expect(entraKnownOnly({ ...who, tenantListed: false }, [])).toBe(true);
    expect(entraKnownOnly({ ...who, tenantListed: false }, ["codefox.ai"])).toBe(true);
  });
});
