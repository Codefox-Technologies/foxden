import { describe, expect, it } from "vitest";
import { canonicalize } from "./canonical";

describe("canonicalize (RFC 8785)", () => {
  it("sorts object keys by UTF-16 code units, recursively", () => {
    expect(canonicalize({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
  });
  it("serializes numbers per ECMAScript (JCS)", () => {
    expect(canonicalize(1)).toBe("1");
    expect(canonicalize(1.5)).toBe("1.5");
    expect(canonicalize(1e21)).toBe("1e+21");
    expect(canonicalize(0.000001)).toBe("0.000001");
  });
  it("rejects non-finite numbers", () => {
    expect(() => canonicalize(Number.NaN as never)).toThrow();
  });
  it("preserves array order and escapes strings like JSON.stringify", () => {
    expect(canonicalize(["", "b"])).toBe('["\\u000b","b"]');
  });
});
