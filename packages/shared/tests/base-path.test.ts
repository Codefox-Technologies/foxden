import { describe, expect, it } from "vitest";
import { normalizeBasePath, withBasePath, withoutBasePath } from "../src/http/base-path";

describe("base path", () => {
  it("is empty, and every helper the identity, when unset", () => {
    expect(normalizeBasePath(undefined)).toBe("");
    expect(normalizeBasePath(" ")).toBe("");
    expect(withBasePath("/api/x", "")).toBe("/api/x");
    expect(withoutBasePath("/api/x", "")).toBe("/api/x");
  });

  it("normalizes a trailing slash and refuses anything that is not a path", () => {
    expect(normalizeBasePath("/meet/")).toBe("/meet");
    expect(() => normalizeBasePath("meet")).toThrow(/NEXT_PUBLIC_BASE_PATH/);
    expect(() => normalizeBasePath("https://x/meet")).toThrow();
    expect(() => normalizeBasePath("//evil")).toThrow();
  });

  it("prefixes a root-relative path once, and leaves the rest alone", () => {
    expect(withBasePath("/api/x", "/meet")).toBe("/meet/api/x");
    expect(withBasePath("/meet/api/x", "/meet")).toBe("/meet/api/x");
    expect(withBasePath("/meet", "/meet")).toBe("/meet");
    expect(withBasePath("/meeting", "/meet")).toBe("/meet/meeting");
    expect(withBasePath("/meet?x=1", "/meet")).toBe("/meet?x=1");
    expect(withBasePath("https://a.test/api", "/meet")).toBe("https://a.test/api");
    expect(withBasePath("//a.test/api", "/meet")).toBe("//a.test/api");
    expect(withBasePath("api/x", "/meet")).toBe("api/x");
  });
});
