import { describe, expect, it } from "vitest";
import { portalDealValue, portalPercentage } from "./money";

describe("portal percentage", () => {
  const confirmed = new Date("2026-08-01T00:00:00Z");

  it("shows a confirmed percentage verbatim", () => {
    expect(portalPercentage({ partnerPct: "5.00", partnerPctConfirmedAt: confirmed })).toEqual({
      agreed: true,
      pct: "5.00",
    });
  });

  it("never renders an unconfirmed deal as 0%", () => {
    // `partner_pct` is NOT NULL DEFAULT '0', so the raw column on an unconfirmed
    // deal reads as "you are getting nothing" — the worst possible false
    // statement to put in front of a partner. Unconfirmed is a different state,
    // not a number.
    const unconfirmed = portalPercentage({ partnerPct: "0", partnerPctConfirmedAt: null });
    expect(unconfirmed).toEqual({ agreed: false });
    expect(unconfirmed).not.toHaveProperty("pct");
  });

  it("keeps a percentage unagreed while an attribution conflict is unresolved", () => {
    // The deal still belongs to them and still appears; only the number waits.
    expect(
      portalPercentage({
        partnerPct: "5.00",
        partnerPctConfirmedAt: confirmed,
        partnerAttributionConflict: true,
      }),
    ).toEqual({ agreed: false });
  });

  it("treats a missing percentage as unagreed rather than zero", () => {
    expect(portalPercentage({ partnerPct: null, partnerPctConfirmedAt: confirmed })).toEqual({
      agreed: false,
    });
  });

  it("never exposes the pool or the sales residual", () => {
    const shown = portalPercentage({ partnerPct: "5.00", partnerPctConfirmedAt: confirmed });
    // The pool (set per instance) and the residual carved
    // out of it are internal: a partner sees their own share and nobody else's.
    expect(shown).toEqual({ agreed: true, pct: "5.00" });
    expect(shown).not.toHaveProperty("poolPct");
    expect(shown).not.toHaveProperty("salesResidualPct");
  });
});

describe("portal deal value", () => {
  const deal = { valueCentimes: 5_000_00n, currency: "USD" };

  it("shows value from Qualified onward", () => {
    for (const stage of [{ role: "qualified" }, { role: "proposal" }, { role: "negotiation" }, { isWon: true }]) {
      expect(portalDealValue(deal, stage), JSON.stringify(stage)).toEqual({
        amountCentimes: "500000",
        currency: "USD",
      });
    }
  });

  it("shows nothing when the deal carries no value", () => {
    expect(portalDealValue({ valueCentimes: null, currency: "USD" }, { isWon: true })).toBeNull();
  });

  it("hides the value on a referral that ended", () => {
    // A figure beside a dead referral is noise at best and a false promise at
    // worst. Asserted because the guard is otherwise unexercised — deleting it
    // would leave every other test green.
    expect(portalDealValue(deal, { isLost: true })).toBeNull();
    // ...whatever role it was given.
    expect(portalDealValue(deal, { isLost: true, role: "proposal" })).toBeNull();
    // ...but not an open stage with no role, which floors at Qualified.
    expect(portalDealValue(deal, {})).not.toBeNull();
  });

  it("serialises money as a string of minor units, never a float", () => {
    const shown = portalDealValue({ valueCentimes: 9_007_199_254_740_993n, currency: "EUR" }, { isWon: true });
    // Beyond Number.MAX_SAFE_INTEGER: a float would round this and quietly
    // misstate a figure a partner may hold us to.
    expect(shown?.amountCentimes).toBe("9007199254740993");
    expect(typeof shown?.amountCentimes).toBe("string");
  });

  it("is a single switch if Bastian's answer comes back no", () => {
    // The answer is a setting now (`portal_show_deal_value`); this pins the
    // other half — that saying no actually withholds the figure.
    expect(portalDealValue({ valueCentimes: 100n, currency: "USD" }, { isWon: true }, false)).toBeNull();
  });
});
