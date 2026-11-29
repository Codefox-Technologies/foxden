import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AssertionClaims, AssertionClient, RedeemResult } from "../src/assertions/types.ts";
import { completeCodefoxSignIn, verifyCodefoxCallback } from "../src/auth/codefox-callback.ts";
import { resetSeenJtis } from "../src/auth/codefox-client.ts";
import { SETUP_REQUIRED } from "../src/auth/first-owner.ts";
import { verifyGoogleCallback } from "../src/auth/google-callback.ts";

const googleConfig = { clientId: "c", clientSecret: "s", redirectUri: "https://x.test/cb" };

function params(query: string): URLSearchParams {
  return new URLSearchParams(query);
}

describe("verifyGoogleCallback — refusals before the exchange", () => {
  const domains = vi.fn(() => ["codefox.ai"]);

  it("refuses in the order the route used to", async () => {
    const stored = { state: "st", nonce: "n" };
    expect(await verifyGoogleCallback({ params: params("error=x"), stored, config: null, allowedDomains: domains }))
      .toEqual({ ok: false, redirect: "/login?error=not_configured" });
    expect(await verifyGoogleCallback({ params: params("error=x"), stored, config: googleConfig, allowedDomains: domains }))
      .toEqual({ ok: false, redirect: "/login?error=cancelled" });
    expect(await verifyGoogleCallback({ params: params("state=st&code=c"), stored: null, config: googleConfig, allowedDomains: domains }))
      .toEqual({ ok: false, redirect: "/login?error=failed" });
    expect(await verifyGoogleCallback({ params: params("state=other&code=c"), stored, config: googleConfig, allowedDomains: domains }))
      .toEqual({ ok: false, redirect: "/login?error=failed" });
    expect(await verifyGoogleCallback({ params: params("state=st"), stored, config: googleConfig, allowedDomains: domains }))
      .toEqual({ ok: false, redirect: "/login?error=failed" });
    // The allowlist is read at step 4 only, never on an early refusal.
    expect(domains).not.toHaveBeenCalled();
  });
});

describe("verifyCodefoxCallback", () => {
  const claims = { sub: "idn_1", email: "a@codefox.ai", name: "A", jti: "j1" } as AssertionClaims;
  const stored = { state: "st", verifier: "v" };

  function client(result: RedeemResult): AssertionClient {
    return {
      redeem: vi.fn(async () => result),
      verify: vi.fn(),
      reportLink: vi.fn(),
    } as unknown as AssertionClient;
  }

  beforeEach(() => resetSeenJtis());

  it("fails closed without a client, and maps admin's no_grant to refused", async () => {
    expect(await verifyCodefoxCallback({ params: params("state=st&code=c"), stored, client: null }))
      .toEqual({ ok: false, reason: "not_configured", redirect: "/login?error=not_configured" });
    const c = client({ ok: true, claims, expiresIn: 60 });
    expect(await verifyCodefoxCallback({ params: params("error=no_grant"), stored, client: c }))
      .toEqual({ ok: false, reason: "refused", redirect: "/login?error=refused" });
    expect(await verifyCodefoxCallback({ params: params("error=other"), stored, client: c }))
      .toEqual({ ok: false, reason: "failed", redirect: "/login?error=failed" });
  });

  it("checks state and code before redeeming", async () => {
    const c = client({ ok: true, claims, expiresIn: 60 });
    expect(await verifyCodefoxCallback({ params: params("state=other&code=c"), stored, client: c }))
      .toEqual({ ok: false, reason: "failed", redirect: "/login?error=failed" });
    expect(await verifyCodefoxCallback({ params: params("state=st"), stored, client: c }))
      .toEqual({ ok: false, reason: "failed", redirect: "/login?error=failed" });
    expect(c.redeem).not.toHaveBeenCalled();
  });

  it("returns the verified claims once, and refuses a replayed jti", async () => {
    const c = client({ ok: true, claims, expiresIn: 60 });
    const first = await verifyCodefoxCallback({ params: params("state=st&code=c"), stored, client: c });
    expect(first).toEqual({ ok: true, client: c, claims });
    expect(c.redeem).toHaveBeenCalledWith("c", "v");
    expect(await verifyCodefoxCallback({ params: params("state=st&code=c"), stored, client: c }))
      .toEqual({ ok: false, reason: "failed", redirect: "/login?error=failed" });
  });

  it("reads a grant revoked between authorize and redeem as refused", async () => {
    const c = client({ ok: false, code: "no_grant" });
    expect(await verifyCodefoxCallback({ params: params("state=st&code=c"), stored, client: c }))
      .toEqual({ ok: false, reason: "refused", redirect: "/login?error=refused" });
  });

  it("refuses a failed redeem", async () => {
    const c = client({ ok: false, code: "http_error" });
    expect(await verifyCodefoxCallback({ params: params("state=st&code=c"), stored, client: c }))
      .toEqual({ ok: false, reason: "failed", redirect: "/login?error=failed" });
  });
});

describe("completeCodefoxSignIn", () => {
  const claims = { sub: "idn_1", email: "a@codefox.ai", name: "A", jti: "j-complete" } as AssertionClaims;
  const stored = { state: "st", verifier: "v" };

  function client(): AssertionClient {
    return {
      redeem: vi.fn(async () => ({ ok: true, claims, expiresIn: 60 })),
      verify: vi.fn(),
      reportLink: vi.fn(async () => ({ ok: true })),
    } as unknown as AssertionClient;
  }

  beforeEach(() => resetSeenJtis());

  it("provisions from the verified claims and reports the link back to admin", async () => {
    const c = client();
    const provision = vi.fn(async () => ({ id: "usr_1" }));
    const result = await completeCodefoxSignIn({ params: params("state=st&code=c"), stored, client: c, provision });
    expect(result).toEqual({ ok: true, user: { id: "usr_1" }, claims });
    expect(provision).toHaveBeenCalledWith(claims);
    expect(c.reportLink).toHaveBeenCalledWith({ identityId: "idn_1", externalUserId: "usr_1" });
  });

  it("never provisions on a failed verification (login-CSRF: a foreign state)", async () => {
    const provision = vi.fn(async () => ({ id: "usr_1" }));
    const result = await completeCodefoxSignIn({ params: params("state=evil&code=c"), stored, client: client(), provision });
    expect(result).toEqual({ ok: false, reason: "failed", redirect: "/login?error=failed" });
    expect(provision).not.toHaveBeenCalled();
  });

  it("refuses a switched-off local account — SSO is not a way around the switch", async () => {
    const c = client();
    const result = await completeCodefoxSignIn({
      params: params("state=st&code=c"), stored, client: c, provision: async () => null, loginPath: "/signin",
    });
    expect(result).toEqual({ ok: false, reason: "account_disabled", redirect: "/signin?error=account_disabled" });
    expect(c.reportLink).not.toHaveBeenCalled();
  });

  it("refuses with the product's own reason when provision says so — first boot's setup_required — and links nothing", async () => {
    const c = client();
    const refreshAccess = vi.fn(async () => {});
    const result = await completeCodefoxSignIn({
      params: params("state=st&code=c"), stored, client: c, provision: async () => SETUP_REQUIRED, refreshAccess,
    });
    expect(result).toEqual({ ok: false, reason: "setup_required", redirect: "/login?error=setup_required" });
    expect(c.reportLink).not.toHaveBeenCalled();
    expect(refreshAccess).not.toHaveBeenCalled();
  });

  it("folds the access feed after an accepted link, before handing the user back", async () => {
    const order: string[] = [];
    const c = client();
    (c.reportLink as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => (order.push("link"), { ok: true }));
    const refreshAccess = vi.fn(async () => void order.push("refresh"));
    const result = await completeCodefoxSignIn({
      params: params("state=st&code=c"), stored, client: c, provision: async () => ({ id: "usr_1" }), refreshAccess,
    });
    expect(result.ok).toBe(true);
    expect(order).toEqual(["link", "refresh"]);
  });

  it("does not fold when the link was refused, threw, or never made", async () => {
    const refreshAccess = vi.fn(async () => {});
    const refused = client();
    (refused.reportLink as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: false, code: "http_error" });
    const threw = client();
    (threw.reportLink as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("ECONNREFUSED"));
    for (const c of [refused, threw]) {
      resetSeenJtis();
      const result = await completeCodefoxSignIn({ params: params("state=st&code=c"), stored, client: c, provision: async () => ({ id: "u" }), refreshAccess });
      expect(result.ok).toBe(true);
    }
    resetSeenJtis();
    await completeCodefoxSignIn({ params: params("state=st&code=c"), stored, client: client(), provision: async () => null, refreshAccess });
    expect(refreshAccess).not.toHaveBeenCalled();
  });

  it("signs in even when admin is down for the link report", async () => {
    const c = client();
    (c.reportLink as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("ECONNREFUSED"));
    const result = await completeCodefoxSignIn({ params: params("state=st&code=c"), stored, client: c, provision: async () => ({ id: "u" }) });
    expect(result.ok).toBe(true);
  });

  it("turns a thrown redeem or provision into `failed`, never a 500", async () => {
    const c = client();
    (c.redeem as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("network"));
    expect((await completeCodefoxSignIn({ params: params("state=st&code=c"), stored, client: c, provision: async () => ({ id: "u" }) })))
      .toEqual({ ok: false, reason: "failed", redirect: "/login?error=failed" });
    expect((await completeCodefoxSignIn({
      params: params("state=st&code=c"), stored, client: client(), provision: async () => { throw new Error("db"); },
    }))).toEqual({ ok: false, reason: "failed", redirect: "/login?error=failed" });
  });
});
