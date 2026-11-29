import { describe, expect, it } from "vitest";
import { sameSecret } from "./secret-compare";

describe("sameSecret", () => {
  it("accepts the identical value", () => {
    expect(sameSecret("the-shared-secret", "the-shared-secret")).toBe(true);
  });

  it("refuses a different value of the same length", () => {
    expect(sameSecret("the-shared-secreT", "the-shared-secret")).toBe(false);
  });

  // The bare `timingSafeEqual` throws on unequal lengths; every call site
  // passes request input, so a throw would be a 500 instead of a refusal.
  it("refuses, never throws, on a length mismatch in either direction", () => {
    expect(sameSecret("the-shared-secre", "the-shared-secret")).toBe(false);
    expect(sameSecret("the-shared-secrets", "the-shared-secret")).toBe(false);
  });

  it("refuses an empty value against a configured one", () => {
    expect(sameSecret("", "the-shared-secret")).toBe(false);
  });

  it("compares bytes, not code units, for non-ASCII input", () => {
    expect(sameSecret("clé", "clé")).toBe(true);
    expect(sameSecret("clé", "cle")).toBe(false);
  });
});
