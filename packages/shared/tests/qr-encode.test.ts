import { describe, expect, it } from "vitest";
import { formatBits, generatorPoly, pickVersion, qrMatrix } from "../src/qr/encode.ts";

describe("GF(256) / Reed-Solomon", () => {
  it("builds the published degree-10 generator polynomial", () => {
    // ISO 18004 Annex A: g(x) for 10 EC codewords, in integer (not alpha) form.
    expect(Array.from(generatorPoly(10))).toEqual([
      1, 216, 194, 159, 111, 199, 94, 95, 113, 157, 193,
    ]);
  });
});

describe("format information", () => {
  it("matches the published level-M string for every mask", () => {
    // Level M is 00; the standard's table of 15-bit format strings.
    const published = [
      0b101010000010010, 0b101000100100101, 0b101111001111100, 0b101101101001011,
      0b100010111111001, 0b100000011001110, 0b100111110010111, 0b100101010100000,
    ];
    for (let mask = 0; mask < 8; mask++) expect(formatBits(mask)).toBe(published[mask]);
  });
});

describe("version selection", () => {
  it("picks the smallest version that fits", () => {
    expect(pickVersion(10)).toBe(1); // 16 codewords at v1
    expect(pickVersion(20)).toBe(2);
    expect(pickVersion(40)).toBe(3);
  });

  it("refuses a payload past version 6 rather than emitting a wrong symbol", () => {
    expect(() => pickVersion(200)).toThrow(/exceeds version 6/);
  });
});

describe("matrix structure", () => {
  const url = "https://sign.codefox.ai/h/AB12CD34EF56";
  const { dark } = qrMatrix(url);

  it("is deterministic for the same input", () => {
    expect(qrMatrix(url).dark).toEqual(dark);
  });
});

