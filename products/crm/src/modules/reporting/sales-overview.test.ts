import { expect, it } from "vitest";
import { percentOf } from "./sales-overview";

it("rounds commission in integer cents without losing precision on large values", () => {
  expect(percentOf("1890000", 15)).toBe("283500");
  expect(percentOf("10", 15)).toBe("2");
  expect(percentOf("0", 15)).toBe("0");
  expect(percentOf("90071992547409910", 15)).toBe("13510798882111487");
});
