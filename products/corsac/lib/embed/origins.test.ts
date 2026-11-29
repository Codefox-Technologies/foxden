import { describe, expect, it } from "vitest";
import {
  framingHeaders,
  isAllowedOrigin,
  isSigningPath,
  normalizeOrigin,
  parseOriginList,
} from "./origins";

describe("normalizeOrigin", () => {
  it("accepts a bare https origin and canonicalises case and a trailing slash", () => {
    expect(normalizeOrigin("https://App.Example.com/")).toBe("https://app.example.com");
    expect(normalizeOrigin("https://app.example.com:8443")).toBe("https://app.example.com:8443");
  });

  it("allows http only for localhost", () => {
    expect(normalizeOrigin("http://localhost:3000")).toBe("http://localhost:3000");
    expect(normalizeOrigin("http://app.example.com")).toBeNull();
  });

  it.each([
    "*",
    "https://*.example.com",
    "https://example.com/app",
    "https://example.com?x=1",
    "https://user:pw@example.com",
    "javascript:alert(1)",
    "example.com",
    "null",
    "",
  ])("refuses %j", (bad) => {
    expect(normalizeOrigin(bad)).toBeNull();
  });
});

describe("parseOriginList", () => {
  it("splits on commas and whitespace, drops invalid entries and duplicates", () => {
    expect(
      parseOriginList("https://a.example.com, https://b.example.com\nhttps://a.example.com *"),
    ).toEqual(["https://a.example.com", "https://b.example.com"]);
  });

  it("is empty for blank or missing input (the default: nobody)", () => {
    expect(parseOriginList("")).toEqual([]);
    expect(parseOriginList(undefined)).toEqual([]);
  });
});

describe("isAllowedOrigin", () => {
  const list = ["https://app.example.com"];

  it("matches the exact origin only", () => {
    expect(isAllowedOrigin("https://app.example.com", list)).toBe(true);
    expect(isAllowedOrigin("https://APP.example.com/", list)).toBe(true);
  });

  it("refuses a lookalike: a suffix, a prefix, another scheme or port", () => {
    expect(isAllowedOrigin("https://app.example.com.evil.test", list)).toBe(false);
    expect(isAllowedOrigin("https://evilapp.example.com", list)).toBe(false);
    expect(isAllowedOrigin("http://localhost", ["https://localhost"])).toBe(false);
    expect(isAllowedOrigin("https://app.example.com:8443", list)).toBe(false);
  });

  it("refuses everything when the list is empty, and a missing candidate", () => {
    expect(isAllowedOrigin("https://app.example.com", [])).toBe(false);
    expect(isAllowedOrigin(null, list)).toBe(false);
  });
});

describe("framingHeaders", () => {
  it("never emits a wildcard, whatever the list holds", () => {
    expect(framingHeaders("/sign/tok_123", parseOriginList("* https://a.example.com"))[
      "Content-Security-Policy"
    ]).not.toContain("*");
  });

  it("isSigningPath is /sign and below, not a prefix lookalike", () => {
    expect(isSigningPath("/sign/abc")).toBe(true);
    expect(isSigningPath("/signature")).toBe(false);
    expect(isSigningPath("/signin")).toBe(false);
  });
});
