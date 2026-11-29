import { describe, expect, it } from "vitest";
import { formatUserCode, normalizeUserCode } from "./service";

/**
 * The user code's shape is a usability control with a security consequence:
 * every character a human can mistype is a code they will re-enter, and a
 * re-entry loop is where somebody starts pasting codes from a chat window.
 */
describe("normalizeUserCode", () => {
  it("accepts what a human actually types", () => {
    expect(normalizeUserCode("BCDF-GHJK")).toBe("BCDFGHJK");
    expect(normalizeUserCode("bcdfghjk")).toBe("BCDFGHJK");
    expect(normalizeUserCode("  BCDF GHJK ")).toBe("BCDFGHJK");
  });

  it("rejects the wrong length, so a truncated paste never hits the database", () => {
    expect(normalizeUserCode("BCDFGHJ")).toBeNull();
    expect(normalizeUserCode("BCDFGHJKL")).toBeNull();
    expect(normalizeUserCode("")).toBeNull();
  });

  it("rejects characters the alphabet deliberately excludes", () => {
    // No vowels (a generated code is never a word) and no 0/O/1/I/L (the
    // pairs people mistype). A code containing them was never issued here.
    for (const bad of ["AAAAAAAA", "OOOOOOOO", "11111111", "IIIIIIII", "LLLLLLLL"]) {
      expect(normalizeUserCode(bad)).toBeNull();
    }
  });

  it("round-trips its own display format", () => {
    const code = "BCDFGHJK";
    expect(normalizeUserCode(formatUserCode(code))).toBe(code);
  });
});
