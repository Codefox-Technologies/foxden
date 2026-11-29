import { describe, expect, it } from "vitest";
import {
  commissionSplit,
  commissionTerms,
  expectedPartnerPayout,
  payoutCurrency,
  defaultPartnerPct,
  expectedCommissionCentimes,
  normalizePartnerPct,
  partnerPctCeiling,
} from "./commission";

/** The pool these tests run at: any rate an instance sets in `partner_commission_pool_pct`. */
const POOL = 20;

describe("commissionSplit (pool = partner + residual)", () => {
  it("carves the partner share out of the pool", () => {
    expect(commissionSplit("0", POOL)).toEqual({ poolPct: 20, partnerPct: 0, salesResidualPct: 20 });
    expect(commissionSplit("5", POOL)).toEqual({ poolPct: 20, partnerPct: 5, salesResidualPct: 15 });
    expect(commissionSplit("3", POOL)).toEqual({ poolPct: 20, partnerPct: 3, salesResidualPct: 17 });
    expect(commissionSplit("20", POOL)).toEqual({ poolPct: 20, partnerPct: 20, salesResidualPct: 0 });
    expect(commissionSplit(5, POOL)).toEqual({ poolPct: 20, partnerPct: 5, salesResidualPct: 15 });
  });

  it("derives the residual without float-widening a fractional rate", () => {
    // 20 - 2.24 as a plain float is 17.759999999999998; the split must be clean.
    expect(commissionSplit("2.24", POOL).salesResidualPct).toBe(17.76);
    expect(String(commissionSplit("2.24", POOL).salesResidualPct)).toBe("17.76");
    // 20 - 2.01 is 17.990000000000002.
    expect(commissionSplit("2.01", POOL).salesResidualPct).toBe(17.99);
    expect(String(commissionSplit("2.01", POOL).salesResidualPct)).toBe("17.99");
  });

  it("carves out of whatever pool the instance sets, a fractional one included", () => {
    expect(commissionSplit("18", 25)).toEqual({ poolPct: 25, partnerPct: 18, salesResidualPct: 7 });
    // 12.5 - 1.12 as a plain float is 11.379999999999999.
    expect(commissionSplit("1.12", 12.5).salesResidualPct).toBe(11.38);
  });

  it("has no sales residual without a pool", () => {
    expect(commissionSplit("40", 0)).toEqual({ poolPct: 0, partnerPct: 40, salesResidualPct: null });
  });
});

describe("expectedCommissionCentimes (deal value × confirmed share, in basis points)", () => {
  it("prices a share with decimals — the deal page threw RangeError on 6.5", () => {
    expect(expectedCommissionCentimes(100000n, "6.5")).toBe(6500n);
    expect(expectedCommissionCentimes(100000n, 6.5)).toBe(6500n);
    // The driver's spelling of numeric(5,2).
    expect(expectedCommissionCentimes(100000n, "6.50")).toBe(6500n);
    expect(expectedCommissionCentimes(100000n, "12.25")).toBe(12250n);
    // 1.12 × 100 is 112.00000000000001 as a float; it must still be 112 bp.
    expect(expectedCommissionCentimes(100000n, "1.12")).toBe(1120n);
  });

  it("keeps whole shares and a zero value exact", () => {
    expect(expectedCommissionCentimes(100000n, "5")).toBe(5000n);
    expect(expectedCommissionCentimes(0n, "6.5")).toBe(0n);
  });
});

describe("defaultPartnerPct", () => {
  // Codefox's rule (Bastian #3/#5, migration 0201), at the test pool.
  const CODEFOX = "partner_owner_and_head_of_sales" as const;
  it("suggests 10% when the head of sales brought the partner (2-way split of 20)", () => {
    expect(defaultPartnerPct(true, POOL, null, CODEFOX)).toBe("10");
  });
  it("suggests 6.67% when a reporting salesperson brought the partner (3-way split)", () => {
    expect(defaultPartnerPct(false, POOL, null, CODEFOX)).toBe("6.67");
  });
  it("splits any pool the same way, whatever the partner's standing rate", () => {
    expect(defaultPartnerPct(false, POOL, "12.00", CODEFOX)).toBe("6.67");
    expect(defaultPartnerPct(true, 25, "12.00", CODEFOX)).toBe("12.5");
    expect(defaultPartnerPct(false, 25, null, CODEFOX)).toBe("8.33");
  });
  // PART-06: who shares the pool is the team's.
  it("gives the partner the whole pool by default, and halves it between the partner and its owner", () => {
    expect(defaultPartnerPct(false, POOL, null, "partner")).toBe("20");
    expect(defaultPartnerPct(true, POOL, null, "partner")).toBe("20");
    expect(defaultPartnerPct(false, POOL, null, "partner_and_owner")).toBe("10");
    expect(defaultPartnerPct(true, POOL, null, "partner_and_owner")).toBe("10");
  });
  it("suggests the partner's standing rate without a pool, or nothing when they have none", () => {
    expect(defaultPartnerPct(true, 0, "12.50", CODEFOX)).toBe("12.5");
    expect(defaultPartnerPct(false, 0, "20.00", "partner")).toBe("20");
    expect(defaultPartnerPct(true, 0, null, "partner_and_owner")).toBe("");
  });
});

describe("normalizePartnerPct (0 to the pool, string, never float-widened)", () => {
  it("accepts the valid boundary values", () => {
    expect(normalizePartnerPct("0", POOL)).toBe("0");
    expect(normalizePartnerPct("5", POOL)).toBe("5");
    expect(normalizePartnerPct("20", POOL)).toBe("20");
    expect(normalizePartnerPct(" 5.00 ", POOL)).toBe("5.00");
  });

  it("rejects a value above the pool, negatives, and non-numbers", () => {
    expect(() => normalizePartnerPct("23", POOL)).toThrow("partner_pct_out_of_range");
    expect(() => normalizePartnerPct("20.01", POOL)).toThrow("partner_pct_out_of_range");
    expect(() => normalizePartnerPct("-1", POOL)).toThrow("partner_pct_out_of_range");
    expect(() => normalizePartnerPct("", POOL)).toThrow("partner_pct_out_of_range");
    expect(() => normalizePartnerPct("abc", POOL)).toThrow("partner_pct_out_of_range");
  });

  it("caps at the instance's own pool", () => {
    expect(normalizePartnerPct("25", 25)).toBe("25");
    expect(() => normalizePartnerPct("25.01", 25)).toThrow("partner_pct_out_of_range");
  });

  // The same ceiling as a partner's standing rate (`partners/validation.ts`).
  it("caps at 100 without a pool", () => {
    expect(partnerPctCeiling(0)).toBe(100);
    expect(partnerPctCeiling(POOL)).toBe(20);
    expect(normalizePartnerPct("100", 0)).toBe("100");
    expect(() => normalizePartnerPct("100.01", 0)).toThrow("partner_pct_out_of_range");
    expect(() => normalizePartnerPct("-1", 0)).toThrow("partner_pct_out_of_range");
  });
});

describe("a partner paid a fixed amount per won deal (PART-12)", () => {
  const share = { commissionKind: "share", commissionPct: "12.00", commissionFixedCentimes: null, commissionFixedCurrency: null };
  const fixed = { commissionKind: "fixed", commissionPct: "12.00", commissionFixedCentimes: 150_000n, commissionFixedCurrency: "USD" };
  const deal = { valueCentimes: 2_000_000n, currency: "AED", partnerPct: "5.00", agreed: true, won: false };

  it("reads the terms, a share whenever the fixed amount is incomplete", () => {
    expect(commissionTerms(share)).toEqual({ kind: "share", pct: "12.00" });
    expect(commissionTerms(fixed)).toEqual({ kind: "fixed", amountCentimes: 150_000n, currency: "USD" });
    expect(commissionTerms({ ...fixed, commissionFixedCurrency: null })).toEqual({ kind: "share", pct: "12.00" });
  });

  it("expects the agreed share of the value, in the deal's currency, as before", () => {
    expect(expectedPartnerPayout(deal, commissionTerms(share))).toEqual({ centimes: 100_000n, currency: "AED" });
    expect(expectedPartnerPayout({ ...deal, agreed: false }, commissionTerms(share))).toBeNull();
    expect(expectedPartnerPayout({ ...deal, valueCentimes: null }, commissionTerms(share))).toBeNull();
    expect(payoutCurrency("AED", commissionTerms(share))).toBe("AED");
  });

  it("expects the fixed amount once won, in its own currency, agreed or not", () => {
    expect(expectedPartnerPayout(deal, commissionTerms(fixed))).toBeNull();
    expect(expectedPartnerPayout({ ...deal, won: true, agreed: false, valueCentimes: null }, commissionTerms(fixed))).toEqual({ centimes: 150_000n, currency: "USD" });
    expect(payoutCurrency("AED", commissionTerms(fixed))).toBe("USD");
  });
});
