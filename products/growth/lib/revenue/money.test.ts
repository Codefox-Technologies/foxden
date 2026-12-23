import { describe, expect, it } from "vitest";
import { moneyList, moneyWords } from "./money";

describe("money as Results writes it", () => {
  it("writes whole units with the code, cents only on a small uneven amount", () => {
    expect(moneyWords({ minor: 18_240_000, currency: "USD" })).toBe("182,400 USD");
    expect(moneyWords({ minor: 1_234, currency: "USD" })).toBe("12.34 USD");
    // Fennec keeps every currency in hundredths (its cents), whatever the currency's own minor unit.
    expect(moneyWords({ minor: 100_000_000, currency: "JPY" })).toBe("1,000,000 JPY");
    expect(moneyWords({ minor: 1_234, currency: "KWD" })).toBe("12.34 KWD");
    expect(moneyWords({ minor: 250_000_000, currency: "KWD" })).toBe("2,500,000 KWD");
    expect(moneyWords({ minor: 1_200_000.5, currency: "EUR" })).toBe("12,000 EUR");
  });
  it("lists several currencies apart, never summed", () => {
    expect(moneyList([{ minor: 18_240_000, currency: "USD" }, { minor: 1_840_000, currency: "EUR" }])).toBe("182,400 USD and 18,400 EUR");
  });
});
