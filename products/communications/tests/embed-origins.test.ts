import { describe, expect, it } from "vitest";
import { frameAncestors, normaliseOrigin, originAllowed } from "@/lib/embed/origins";

describe("normaliseOrigin", () => {
  it("canonicalises scheme, host and port", () => {
    expect(normaliseOrigin(" HTTPS://Www.Example.com ")).toBe("https://www.example.com");
    expect(normaliseOrigin("https://example.com:443")).toBe("https://example.com");
    expect(normaliseOrigin("https://example.com:8443")).toBe("https://example.com:8443");
    expect(normaliseOrigin("http://localhost:3000")).toBe("http://localhost:3000");
    expect(normaliseOrigin("http://127.0.0.1:3027")).toBe("http://127.0.0.1:3027");
  });
  it("keeps a leftmost-label wildcard", () => {
    expect(normaliseOrigin("https://*.example.com")).toBe("https://*.example.com");
    expect(normaliseOrigin("https://*.Example.com:8443")).toBe("https://*.example.com:8443");
  });
  it.each([
    ["ftp://example.com", /https/],
    ["http://example.com", /https/],
    ["https://example.com/path", /path|query|hash/],
    ["https://example.com/", /path|query|hash/],
    ["https://example.com?x=1", /path|query|hash/],
    ["https://user:pw@example.com", /credentials/],
    ["https://ex*ample.com", /wildcard/],
    ["https://*.com", /wildcard/],
    ["https://*.localhost", /wildcard/],
    ["example.com", /origin/],
    ["", /origin/],
  ])("refuses %s", (entry, message) => {
    expect(() => normaliseOrigin(entry)).toThrow(expect.objectContaining({ code: "invalid_origin", status: 400, message: expect.stringMatching(message) }));
  });
});

describe("originAllowed", () => {
  const allowed = ["https://www.example.com", "https://*.shop.example", "http://localhost:3000"];
  it("accepts exact matches and the instance origin", () => {
    expect(originAllowed("https://www.example.com", allowed, "https://chat.example.com")).toBe(true);
    expect(originAllowed("https://chat.example.com", [], "https://chat.example.com")).toBe(true);
    expect(originAllowed("http://localhost:3000", allowed, "https://chat.example.com")).toBe(true);
  });
  it("matches wildcard subdomains but never the apex, another scheme or another port", () => {
    expect(originAllowed("https://eu.shop.example", allowed, "x")).toBe(true);
    expect(originAllowed("https://a.b.shop.example", allowed, "x")).toBe(true);
    expect(originAllowed("https://shop.example", allowed, "x")).toBe(false);
    expect(originAllowed("http://eu.shop.example", allowed, "x")).toBe(false);
    expect(originAllowed("https://eu.shop.example:8443", allowed, "x")).toBe(false);
  });
  it("rejects anything that is not a bare origin", () => {
    expect(originAllowed("https://www.example.com/", allowed, "x")).toBe(false);
    expect(originAllowed("null", allowed, "x")).toBe(false);
    expect(originAllowed("", allowed, "x")).toBe(false);
  });
});

describe("frameAncestors", () => {
  it("always includes self and lists the origins verbatim", () => {
    expect(frameAncestors([])).toBe("frame-ancestors 'self'");
    expect(frameAncestors(["https://www.example.com", "https://*.shop.example"])).toBe("frame-ancestors 'self' https://www.example.com https://*.shop.example");
  });
});
