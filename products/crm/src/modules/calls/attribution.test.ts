import { describe, expect, it } from "vitest";
import { callMatchesPhone } from "./attribution";

describe("callMatchesPhone", () => {
  const contact = "+41761234567";

  it("matches the same number in different provider formats", () => {
    expect(callMatchesPhone("+41 76 123 45 67", contact)).toBe(true);
    expect(callMatchesPhone("0041761234567", contact)).toBe(true);
    expect(callMatchesPhone("+41761234567", contact)).toBe(true);
  });

  it("does NOT match a different number", () => {
    expect(callMatchesPhone("+41761234568", contact)).toBe(false);
  });

  it("does NOT cross-wire different country codes sharing trailing digits", () => {
    // same trailing 1234567, different country code → distinct people
    expect(callMatchesPhone("+15551234567", "+445551234567")).toBe(false);
  });

  it("is safe on empty / unparseable numbers", () => {
    expect(callMatchesPhone(null, contact)).toBe(false);
    expect(callMatchesPhone("", contact)).toBe(false);
    expect(callMatchesPhone("anonymous", contact)).toBe(false);
  });
});
