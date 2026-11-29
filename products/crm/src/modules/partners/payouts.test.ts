import { describe, expect, it } from "vitest";
import { parsePayoutAmount } from "./payouts";

describe("parsePayoutAmount (signed minor units)", () => {
  it("accepts positive payouts and negative clawbacks", () => {
    expect(parsePayoutAmount("50000")).toBe(50000n);
    expect(parsePayoutAmount("-50000")).toBe(-50000n);
    expect(parsePayoutAmount(" 1 ")).toBe(1n);
  });

  it("rejects zero, empty, decimals and non-numbers", () => {
    expect(() => parsePayoutAmount("0")).toThrow("payout_amount_invalid");
    expect(() => parsePayoutAmount("")).toThrow("payout_amount_invalid");
    expect(() => parsePayoutAmount("50.5")).toThrow("payout_amount_invalid");
    expect(() => parsePayoutAmount("abc")).toThrow("payout_amount_invalid");
  });
});
