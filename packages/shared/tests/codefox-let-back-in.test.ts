import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssertionClaims, AssertionClient } from "../src/assertions/types.ts";
import { completeCodefoxSignIn } from "../src/auth/codefox-callback.ts";

/** Somebody Admin has just let back in, at the door before the product's next fold of Admin's people. */
describe("a switched-off account at the door", () => {
  let n = 0;
  const client = {
    redeem: async () => ({ ok: true, claims: { sub: "idn_ada", email: "ada@example.com", jti: `let-back-in-${n++}` } as unknown as AssertionClaims }),
    reportLink: async () => ({ ok: true }),
  } as unknown as AssertionClient;
  const signIn = (off: { on: boolean }, syncPeople?: () => Promise<unknown>) =>
    completeCodefoxSignIn({
      params: new URLSearchParams({ state: "s".repeat(43), code: "c" }),
      stored: { state: "s".repeat(43), verifier: "v" },
      client,
      provision: async () => (off.on ? { id: "usr_ada" } : null),
      syncPeople,
    });
  beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());

  it("is let in when Admin's newer grant switches it back on", async () => {
    const account = { on: false };
    expect(await signIn(account, async () => void (account.on = true))).toMatchObject({ ok: true, user: { id: "usr_ada" } });
  });

  it("stays out when Admin has not let it back in: signing in is never a way around the switch", async () => {
    const sync = vi.fn(async () => {});
    expect(await signIn({ on: false }, sync)).toMatchObject({ ok: false, reason: "account_disabled" });
    expect(sync).toHaveBeenCalledTimes(1);
    expect(await signIn({ on: false })).toMatchObject({ ok: false, reason: "account_disabled" });
  });

  it("reads nothing from Admin for an account that is on", async () => {
    const sync = vi.fn(async () => {});
    expect(await signIn({ on: true }, sync)).toMatchObject({ ok: true });
    expect(sync).not.toHaveBeenCalled();
  });
});
