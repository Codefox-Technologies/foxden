import { describe, expect, it } from "vitest";
import { signingHref } from "./signing-href";

describe("signingHref", () => {
  it("is /sign/<token> at the root of a host", () => {
    expect(signingHref("tok", "")).toBe("/sign/tok");
  });
  it("is prefixed even when the base path is /sign itself (the playground)", () => {
    expect(signingHref("tok", "/sign")).toBe("/sign/sign/tok");
  });
});
