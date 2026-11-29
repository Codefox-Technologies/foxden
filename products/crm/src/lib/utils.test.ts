import { describe, expect, it } from "vitest";
import { externalHref, formatRate } from "./utils";

describe("externalHref", () => {
  it("returns null for blanks", () => {
    expect(externalHref(null)).toBeNull();
    expect(externalHref("")).toBeNull();
    expect(externalHref("   ")).toBeNull();
  });

  it("keeps existing http(s) URLs", () => {
    expect(externalHref("https://linkedin.com/in/corwin")).toBe("https://linkedin.com/in/corwin");
    expect(externalHref("http://www.linkedin.com/in/x")).toBe("http://www.linkedin.com/in/x");
  });

  it("prepends https:// to bare values", () => {
    expect(externalHref("linkedin.com/in/corwin")).toBe("https://linkedin.com/in/corwin");
    expect(externalHref("/linkedin.com/in/x")).toBe("https://linkedin.com/in/x");
  });

  it("rejects non-http(s) schemes", () => {
    expect(externalHref("javascript:alert(1)")).toBeNull();
    expect(externalHref("mailto:x@y.z")).toBeNull();
  });
});

describe("formatRate", () => {
  it("prints a rate as a whole percentage", () => {
    expect(formatRate(0.426)).toBe("43%");
    expect(formatRate(1)).toBe("100%");
    expect(formatRate(0)).toBe("0%");
  });
  it("prints a dash, not 0%, when there is no rate", () => {
    expect(formatRate(null)).toBe("—");
  });
});
