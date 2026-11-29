import { describe, expect, it } from "vitest";
import { lineTotalCentimes, quoteTotals, scaledInt } from "./totals";

describe("scaledInt", () => {
  it("reads what the numeric columns actually return", () => {
    expect(scaledInt("2.500", 3)).toBe(2500n);
    expect(scaledInt("1", 3)).toBe(1000n);
    expect(scaledInt("0.00", 2)).toBe(0n);
    expect(scaledInt("12.50", 2)).toBe(1250n);
    expect(scaledInt("100.00", 2)).toBe(10000n);
    expect(scaledInt("-12.50", 2)).toBe(-1250n);
  });

  it("refuses something that is not a number", () => {
    expect(() => scaledInt("", 2)).toThrow(/not a number/i);
    expect(() => scaledInt("abc", 2)).toThrow(/not a number/i);
    expect(() => scaledInt("1.2.3", 2)).toThrow(/not a number/i);
  });
});

describe("lineTotalCentimes", () => {
  it("multiplies quantity by price", () => {
    expect(
      lineTotalCentimes({ quantity: "2.000", unitPriceCentimes: 125000n, discountPct: "0.00" }),
    ).toBe(250000n);
  });

  it("takes a fractional quantity", () => {
    // 2.5 days at 45.00 = 112.50
    expect(
      lineTotalCentimes({ quantity: "2.500", unitPriceCentimes: 4500n, discountPct: "0.00" }),
    ).toBe(11250n);
  });

  it("applies the line's own discount", () => {
    // 1000.00 less 12.5% = 875.00
    expect(
      lineTotalCentimes({ quantity: "1.000", unitPriceCentimes: 100000n, discountPct: "12.50" }),
    ).toBe(87500n);
  });

  /**
   * 3 × 3.33 less 10% is 8.991, which has to land somewhere. Half away from
   * zero gives 8.99 — the same answer a spreadsheet gives, which is what the
   * customer will be checking against.
   */
  it("rounds half away from zero rather than truncating", () => {
    expect(
      lineTotalCentimes({ quantity: "3.000", unitPriceCentimes: 333n, discountPct: "10.00" }),
    ).toBe(899n);
    // 0.5 × 3 = 1.5 → 2, not 1.
    expect(
      lineTotalCentimes({ quantity: "0.500", unitPriceCentimes: 3n, discountPct: "0.00" }),
    ).toBe(2n);
  });

  it("handles a full discount and a zero price", () => {
    expect(
      lineTotalCentimes({ quantity: "4.000", unitPriceCentimes: 5000n, discountPct: "100.00" }),
    ).toBe(0n);
    expect(
      lineTotalCentimes({ quantity: "4.000", unitPriceCentimes: 0n, discountPct: "0.00" }),
    ).toBe(0n);
  });
});

describe("quoteTotals", () => {
  const lines = [
    { quantity: "1.000", unitPriceCentimes: 12850000n, discountPct: "0.00" }, // 128 500.00
    { quantity: "2.500", unitPriceCentimes: 450000n, discountPct: "0.00" }, //    11 250.00
  ];

  it("adds the lines up and leaves them alone with no overall discount", () => {
    expect(quoteTotals(lines, "0.00")).toEqual({
      subtotalCentimes: 13975000n,
      discountCentimes: 0n,
      totalCentimes: 13975000n,
      taxCentimes: 0n,
      taxes: [],
      grandTotalCentimes: 13975000n,
    });
  });

  it("takes the overall discount off the subtotal", () => {
    // 139 750.00 less 5% = 132 762.50
    expect(quoteTotals(lines, "5.00")).toEqual({
      subtotalCentimes: 13975000n,
      discountCentimes: 698750n,
      totalCentimes: 13276250n,
      taxCentimes: 0n,
      taxes: [],
      grandTotalCentimes: 13276250n,
    });
  });

  /**
   * The two discounts compound rather than adding: 10% off a line already 10%
   * off is 81% of list, not 80%. Getting this wrong is a silent 1% giveaway.
   */
  it("compounds the line discount and the overall discount", () => {
    const discounted = [{ quantity: "1.000", unitPriceCentimes: 100000n, discountPct: "10.00" }];
    expect(quoteTotals(discounted, "10.00").totalCentimes).toBe(81000n);
  });

  it("comes to nothing when there are no lines", () => {
    expect(quoteTotals([], "0.00")).toEqual({
      subtotalCentimes: 0n,
      discountCentimes: 0n,
      totalCentimes: 0n,
      taxCentimes: 0n,
      taxes: [],
      grandTotalCentimes: 0n,
    });
  });

  /**
   * Tax is charged on what is left after the overall discount, never on the
   * subtotal — quoting VAT on money the customer is not being asked for is the
   * kind of error a buyer finds and we do not.
   */
  it("charges the tax on the discounted total, not the subtotal", () => {
    // 139 750.00 less 5% = 132 762.50; 15% of that is 19 914.375 → 19 914.38
    const t = quoteTotals(lines, "5.00", "15");
    expect(t.totalCentimes).toBe(13276250n);
    expect(t.taxCentimes).toBe(1991438n);
    expect(t.grandTotalCentimes).toBe(15267688n);
  });

  it("adds up on the page: net plus tax is exactly the grand total", () => {
    for (const rate of ["5", "7.5", "15", "20", "0.01"]) {
      const t = quoteTotals(lines, "3.33", rate);
      expect(t.totalCentimes + t.taxCentimes, rate).toBe(t.grandTotalCentimes);
      expect(t.subtotalCentimes - t.discountCentimes, rate).toBe(t.totalCentimes);
    }
  });

  it("leaves an untaxed quote exactly as it was", () => {
    const untaxed = quoteTotals(lines, "5.00", "0");
    expect(untaxed.taxCentimes).toBe(0n);
    expect(untaxed.grandTotalCentimes).toBe(untaxed.totalCentimes);
    // The default is the same thing, for every caller written before tax existed.
    expect(quoteTotals(lines, "5.00")).toEqual(untaxed);
  });

  /**
   * Rounding happens once per line and once at the end, never to a running
   * float, so a hundred identical lines come to exactly a hundred times one.
   * 3.33 less 10% is 2.997, which rounds to 3.00 — and a hundred of them is
   * 300.00 on the nose, not 299.70 and not 299.71.
   */
  it("does not drift across a long quote", () => {
    const line = { quantity: "1.000", unitPriceCentimes: 333n, discountPct: "10.00" };
    expect(lineTotalCentimes(line)).toBe(300n);
    const many = Array.from({ length: 100 }, () => line);
    expect(quoteTotals(many, "0.00").subtotalCentimes).toBe(30000n);
  });
});

// DEAL-13 (Day 8): a line may carry its own rate; each rate's lines are taxed together, after the overall discount.
describe("quoteTotals with a tax rate per line", () => {
  const line = (unitPriceCentimes: bigint, taxPct?: string | null) => ({ quantity: "1.000", unitPriceCentimes, discountPct: "0.00", taxPct });

  it("is the single tax it always was while every line takes the quote's rate", () => {
    const lines = [
      { quantity: "2.500", unitPriceCentimes: 123457n, discountPct: "10.00" },
      { quantity: "3.000", unitPriceCentimes: 99999n, discountPct: "0.00", taxPct: null },
      { quantity: "1.333", unitPriceCentimes: 3333n, discountPct: "12.50" },
    ];
    const totals = quoteTotals(lines, "7.50", "5.00");
    // The numbers before lines carried a rate: the net once, then 5% of it, rounded once.
    expect(totals).toMatchObject({ subtotalCentimes: 581663n, totalCentimes: 538038n, taxCentimes: 26902n, grandTotalCentimes: 564940n });
    expect(totals.taxes).toEqual([{ pct: "5.00", taxCentimes: 26902n }]);
  });

  it("takes a line's own rate over the quote's, and one rate however it is spelt", () => {
    const totals = quoteTotals([line(10000n, "20"), line(5000n, "20.00"), line(1000n)], "0", "5.00");
    expect(totals.taxes).toEqual([
      { pct: "20", taxCentimes: 3000n },
      { pct: "5.00", taxCentimes: 50n },
    ]);
    expect(totals.taxCentimes).toBe(3050n);
    expect(totals.grandTotalCentimes).toBe(16000n + 3050n);
  });

  it("taxes each rate's share after the overall discount, rounding once per rate, half away from zero", () => {
    // 3.33 at 20% and 3.33 at 5%, 10% off: nets 2.997 and 2.997, so 0.5994 → 0.60 and 0.14985 → 0.15.
    const totals = quoteTotals([line(333n, "20"), line(333n, "5")], "10.00", "0");
    expect(totals.subtotalCentimes).toBe(666n);
    expect(totals.totalCentimes).toBe(599n); // 5.994 → 5.99
    expect(totals.taxes.map((t) => t.taxCentimes)).toEqual([60n, 15n]);
    expect(totals.grandTotalCentimes).toBe(599n + 75n);
  });

  it("says nothing for a rate that adds nothing, so a 0% line beside a taxed one prints one tax row", () => {
    const totals = quoteTotals([line(10000n, "0"), line(10000n)], "0", "15.00");
    expect(totals.taxes).toEqual([{ pct: "15.00", taxCentimes: 1500n }]);
    expect(quoteTotals([line(10000n, "15")], "0", "0").taxes).toEqual([{ pct: "15", taxCentimes: 1500n }]);
    expect(quoteTotals([], "0", "15.00")).toMatchObject({ taxCentimes: 0n, taxes: [] });
  });
});
