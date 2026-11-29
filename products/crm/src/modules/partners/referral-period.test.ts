import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import messages from "../../../messages/en.json";
import { isPastReferralPeriod, referralPeriodEnd } from "./referral-period";

describe("referralPeriodEnd (referral_period_months on — Bastian #1/#7)", () => {
  // 12 is the fallback and production's period: these are today's answers.
  it("adds 12 months (same month/day, next year)", () => {
    expect(referralPeriodEnd("2026-07-01", 12)).toBe("2027-07-01");
    expect(referralPeriodEnd("2026-01-31", 12)).toBe("2027-01-31");
    expect(referralPeriodEnd("2026-12-15", 12)).toBe("2027-12-15");
  });

  it("clamps a Feb-29 start to Feb 28 in a common end-year", () => {
    // 2028 is a leap year; +12 months lands in 2029 (common) → clamp.
    expect(referralPeriodEnd("2028-02-29", 12)).toBe("2029-02-28");
  });

  it("adds any number of calendar months, across a year end", () => {
    expect(referralPeriodEnd("2026-03-15", 6)).toBe("2026-09-15");
    expect(referralPeriodEnd("2026-07-01", 6)).toBe("2027-01-01");
    expect(referralPeriodEnd("2026-07-01", 120)).toBe("2036-07-01");
  });

  it("clamps to the last day of a month too short for the start day", () => {
    expect(referralPeriodEnd("2026-01-31", 1)).toBe("2026-02-28");
    expect(referralPeriodEnd("2028-01-31", 1)).toBe("2028-02-29"); // leap year
    expect(referralPeriodEnd("2026-08-31", 6)).toBe("2027-02-28");
    expect(referralPeriodEnd("2026-03-31", 1)).toBe("2026-04-30");
  });

  it("returns null for a missing or malformed start", () => {
    expect(referralPeriodEnd(null, 12)).toBeNull();
    expect(referralPeriodEnd("", 12)).toBeNull();
    expect(referralPeriodEnd("2026/07/01", 12)).toBeNull();
    expect(referralPeriodEnd("nope", 12)).toBeNull();
  });
});

describe("isPastReferralPeriod", () => {
  it("is true only when the payout date is strictly after the end", () => {
    expect(isPastReferralPeriod("2027-07-02", "2027-07-01")).toBe(true);
    expect(isPastReferralPeriod("2027-07-01", "2027-07-01")).toBe(false); // on the last day
    expect(isPastReferralPeriod("2026-08-01", "2027-07-01")).toBe(false);
  });
  it("is false when either date is missing (nothing to warn about)", () => {
    expect(isPastReferralPeriod(null, "2027-07-01")).toBe(false);
    expect(isPastReferralPeriod("2027-08-01", null)).toBe(false);
  });
});

// The deal card names the period it counts: 12 reads as it always has.
describe("the deal card's period line", () => {
  const t = createTranslator({ locale: "en", messages, namespace: "deals.referral" });

  it("names the configured number of months", () => {
    expect(t("period", { months: 12 })).toBe("Referral period (12 months)");
    expect(t("setStart", { months: 12 })).toBe(
      "Set the date revenue was first collected to start the 12-month cap.",
    );
    expect(t("period", { months: 1 })).toBe("Referral period (1 month)");
    expect(t("setStart", { months: 6 })).toBe("Set the date revenue was first collected to start the 6-month cap.");
  });
});
