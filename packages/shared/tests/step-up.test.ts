import { describe, expect, it } from "vitest";
import { STEP_UP_MAX_AGE_MS, stepUpFresh, stepUpSatisfied } from "../src/auth/step-up.ts";

const NOW = new Date("2026-11-17T12:00:00Z");
const actor = (session: { reauthAt?: Date | null; codefoxSid?: string | null }, hasPassword?: boolean) => ({
  userId: "usr_1",
  session: { id: "ses_1", reauthAt: session.reauthAt ?? null, codefoxSid: session.codefoxSid ?? null },
  ...(hasPassword === undefined ? {} : { hasPassword }),
});

describe("stepUpSatisfied: a password is asked only of an account that has one", () => {
  it("a person signed in through Codefox Admin is never asked, even with no stamp", () => {
    expect(stepUpSatisfied(actor({ codefoxSid: "sid_admin" }, true), NOW)).toBe(true);
    expect(stepUpSatisfied(actor({ codefoxSid: "sid_admin" }), NOW)).toBe(true);
  });

  it("an account with no password (a Google or Microsoft sign-in) is never asked", () => {
    expect(stepUpSatisfied(actor({}, false), NOW)).toBe(true);
  });

  it("a password account on a password session re-confirms: refused with no stamp or a stale one", () => {
    expect(stepUpSatisfied(actor({}, true), NOW)).toBe(false);
    expect(stepUpSatisfied(actor({}), NOW)).toBe(false);
    const stale = new Date(NOW.getTime() - STEP_UP_MAX_AGE_MS);
    expect(stepUpSatisfied(actor({ reauthAt: stale }, true), NOW)).toBe(false);
  });

  it("a password account with a fresh stamp goes ahead, and a product may choose its own window", () => {
    const fresh = new Date(NOW.getTime() - 60_000);
    expect(stepUpSatisfied(actor({ reauthAt: fresh }, true), NOW)).toBe(true);
    expect(stepUpSatisfied(actor({ reauthAt: fresh }, true), NOW, 30_000)).toBe(false);
  });
});

describe("stepUpFresh", () => {
  it("is false with no stamp and true just inside the window", () => {
    expect(stepUpFresh(null, NOW)).toBe(false);
    expect(stepUpFresh(new Date(NOW.getTime() - STEP_UP_MAX_AGE_MS + 1), NOW)).toBe(true);
  });
});
