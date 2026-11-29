import { describe, expect, it } from "vitest";
import { parseRange } from "./serve";
import { safeFileName } from "./upload";

describe("safeFileName", () => {
  it("keeps the last path part, and what a person typed in it", () => {
    expect(safeFileName("../../etc/passwd")).toBe("passwd");
    expect(safeFileName("C:\\Users\\ada\\Proposal, v2 (final).pdf")).toBe("Proposal, v2 (final).pdf");
    expect(safeFileName("Café déjà vu.pdf")).toBe("Café déjà vu.pdf");
    expect(safeFileName('a"b<c>\u0000d.txt')).toBe("a_b_c__d.txt");
    expect(safeFileName("   ")).toBeNull();
    expect(safeFileName(null)).toBeNull();
  });
});

describe("parseRange", () => {
  it("reads one range, open-ended or from the end", () => {
    expect(parseRange(null, 100)).toBeUndefined();
    expect(parseRange("bytes=0-9", 100)).toEqual({ start: 0, end: 9 });
    expect(parseRange("bytes=90-", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=50-500", 100)).toEqual({ start: 50, end: 99 });
  });
  it("refuses a range outside the file, and serves the whole file for several", () => {
    expect(parseRange("bytes=100-", 100)).toBe("unsatisfiable");
    expect(parseRange("bytes=-0", 100)).toBe("unsatisfiable");
    expect(parseRange("bytes=0-1,5-6", 100)).toBeUndefined();
    expect(parseRange("items=0-1", 100)).toBeUndefined();
  });
});
