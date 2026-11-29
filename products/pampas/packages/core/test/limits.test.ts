import { describe, expect, it } from "vitest";
import { regexIsSafe } from "../src/limits";

describe("regexIsSafe", () => {
  it("rejects nested quantifiers", () => {
    expect(regexIsSafe("(a+)+$")).toBe(false);
  });
  it("rejects quantified alternation", () => {
    expect(regexIsSafe("(a|aa)+")).toBe(false);
    expect(regexIsSafe("(a|b)*c")).toBe(false);
  });
  it("accepts un-quantified alternation", () => {
    expect(regexIsSafe("^(foo|bar)$")).toBe(true);
  });
  it("accepts ordinary patterns", () => {
    expect(regexIsSafe("^[A-Z]+$")).toBe(true);
    expect(regexIsSafe("^\\d{4}-\\d{2}$")).toBe(true);
    expect(regexIsSafe("^[a-z0-9._%+-]+@[a-z0-9.-]+\\.[a-z]{2,}$")).toBe(true);
  });
  it("rejects a quantifier or alternation hidden inside a nested group", () => {
    for (const p of ["^((a+))+$", "^((?:a+))+$", "^((a|a))*$", "(((a+)))+", "((a*)b)+", "((a){2,})+", "((?:a|b)c)*"]) {
      expect(regexIsSafe(p), p).toBe(false);
    }
  });
  it("accepts ordinary patterns with brackets, escaped brackets and character classes", () => {
    for (const p of ["^[A-Z]{2}\\d{6}$", "^\\d{3}-\\d{4}$", "^(foo|bar)$", "^(abc)(def)$", "^[a-z0-9._-]+@example\\.com$", "^\\(\\d{3}\\) \\d{4}$", "^[(|)]+$"]) {
      expect(regexIsSafe(p), p).toBe(true);
    }
  });
  it("keeps rejecting what the earlier checks rejected", () => {
    expect(regexIsSafe("^[()+*|]{1,5}$")).toBe(false);
  });
});
