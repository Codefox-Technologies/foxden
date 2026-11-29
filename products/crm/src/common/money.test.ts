import { describe, expect, it } from "vitest";
import {
  compactMoney,
  formatCentimes,
  normalizeImportedAmount,
  parseAmountToCentimes,
  sumByCurrency,
} from "./money";

describe("parseAmountToCentimes", () => {
  it("parses plain and decimal amounts", () => {
    expect(parseAmountToCentimes("150000")).toBe(15_000_000n);
    expect(parseAmountToCentimes("12500.50")).toBe(1_250_050n);
    expect(parseAmountToCentimes("12 500.5")).toBe(1_250_050n);
  });
  it("rejects invalid input", () => {
    expect(() => parseAmountToCentimes("abc")).toThrow();
    expect(() => parseAmountToCentimes("1.234")).toThrow();
  });
});

describe("formatCentimes", () => {
  it("formats with thousands separators", () => {
    expect(formatCentimes(15_000_000n)).toBe("150 000 USD");
    expect(formatCentimes("1250050", "AED")).toBe("12 500.50 AED");
  });

  // The printed quote: "3 963 GBP" sat over "792.60 GBP" in one column.
  it("keeps a whole amount's pence when asked to, and only then", () => {
    expect(formatCentimes(396300n, "GBP", { padCents: true })).toBe("3 963.00 GBP");
    expect(formatCentimes(79260n, "GBP", { padCents: true })).toBe("792.60 GBP");
    expect(formatCentimes(0n, "GBP", { padCents: true })).toBe("0.00 GBP");
    expect(formatCentimes("-4500", "GBP", { padCents: true })).toBe("−45.00 GBP");
    expect(formatCentimes(396300n, "GBP")).toBe("3 963 GBP");
  });
});

describe("sumByCurrency", () => {
  it("keeps USD and AED totals separate instead of adding them", () => {
    expect(
      sumByCurrency([
        { valueCentimes: "1000", currency: "USD" },
        { valueCentimes: "500", currency: "AED" },
        { valueCentimes: "2000", currency: "USD" },
      ]),
    ).toEqual([
      { currency: "USD", total: 3000n },
      { currency: "AED", total: 500n },
    ]);
  });
  it("skips null and zero values", () => {
    expect(
      sumByCurrency([
        { valueCentimes: null, currency: "USD" },
        { valueCentimes: "0", currency: "USD" },
        { valueCentimes: "42", currency: "AED" },
      ]),
    ).toEqual([{ currency: "AED", total: 42n }]);
  });
  it("returns empty when nothing has value", () => {
    expect(sumByCurrency([{ valueCentimes: null, currency: "USD" }])).toEqual([]);
  });
});

describe("parseAmountToCentimes and the decimal comma", () => {
  // The bug, stated as the test that would have caught it: a hundred times the
  // amount, silently, on every row.
  it("reads a comma decimal as a decimal, not as grouping", () => {
    expect(parseAmountToCentimes("1 234,56")).toBe(123_456n);
    expect(parseAmountToCentimes("1234,56")).toBe(123_456n);
    expect(parseAmountToCentimes("0,5")).toBe(50n);
    expect(parseAmountToCentimes("-1 234,56")).toBe(-123_456n);
  });

  it("still reads a comma as grouping when that is what it is", () => {
    expect(parseAmountToCentimes("1,234")).toBe(123_400n);
    expect(parseAmountToCentimes("1,234,567")).toBe(123_456_700n);
    expect(parseAmountToCentimes("1,234.56")).toBe(123_456n);
  });

  it("handles the European form where the dot groups and the comma decides", () => {
    expect(parseAmountToCentimes("1.234,56")).toBe(123_456n);
    expect(parseAmountToCentimes("1.234.567,89")).toBe(123_456_789n);
  });

  it("keeps every existing house-format result unchanged", () => {
    expect(parseAmountToCentimes("12 500.50")).toBe(1_250_050n);
    expect(parseAmountToCentimes("128500.00")).toBe(12_850_000n);
    expect(parseAmountToCentimes("42")).toBe(4_200n);
    expect(parseAmountToCentimes("-5.00")).toBe(-500n);
  });

  // The form boundary stays strict. The importer is the lenient one, and it
  // calls normalizeImportedAmount itself before it gets here.
  it("refuses an amount with anything in it that is not an amount", () => {
    expect(() => parseAmountToCentimes("R 1 234,56")).toThrow(/Invalid amount/);
    expect(() => parseAmountToCentimes("100 units")).toThrow(/Invalid amount/);
    expect(() => parseAmountToCentimes("USD100")).toThrow(/Invalid amount/);
    expect(() => parseAmountToCentimes("")).toThrow(/Invalid amount/);
    expect(() => parseAmountToCentimes("1.234.567")).toThrow(/Invalid amount/);
    // "+" would be stripped by the normalizer rather than parsed, turning
    // "12000+3000" into 120 003 000. Refused instead.
    expect(() => parseAmountToCentimes("12000+3000")).toThrow(/Invalid amount/);
    expect(() => parseAmountToCentimes("+100")).toThrow(/Invalid amount/);
    // A stray "-" survives the normalizer and fails the shape check.
    expect(() => parseAmountToCentimes("12000-3000")).toThrow(/Invalid amount/);
    expect(() => parseAmountToCentimes("-")).toThrow(/Invalid amount/);
    expect(() => parseAmountToCentimes(".")).toThrow(/Invalid amount/);
    expect(() => parseAmountToCentimes("12.345")).toThrow(/Invalid amount/);
  });

  it("normalizeImportedAmount stays lenient for a cell somebody else wrote", () => {
    expect(normalizeImportedAmount("R 1 234,56")).toBe("1234.56");
    expect(parseAmountToCentimes(normalizeImportedAmount("R 1 234,56"))).toBe(123_456n);
  });
});

describe("compactMoney", () => {
  it("keeps the half-thousand an axis is ruled at", () => {
    // 1 500 printed as "2k" was the bug: evenly spaced gridlines, uneven labels.
    expect(compactMoney(150_000, "USD")).toBe("USD 1.5k");
    expect(compactMoney(250_000, "USD")).toBe("USD 2.5k");
    expect(compactMoney(200_000, "USD")).toBe("USD 2k");
  });
  it("switches to millions, and stays whole under a thousand", () => {
    expect(compactMoney(150_000_000, "ZAR")).toBe("ZAR 1.5m");
    expect(compactMoney(300_000_000, "ZAR")).toBe("ZAR 3m");
    expect(compactMoney(48_000, "AED")).toBe("AED 480");
    expect(compactMoney(0, "AED")).toBe("AED 0");
  });
  it("rounds to whole units before choosing the scale", () => {
    // 999.60 is 1 000 once rounded, so it reads as "1k" and never as "1000".
    expect(compactMoney(99_960, "USD")).toBe("USD 1k");
  });
  it("prints the bare number when there is no currency to name", () => {
    expect(compactMoney(150_000, null)).toBe("1.5k");
    expect(compactMoney(150_000, "")).toBe("1.5k");
  });
});
