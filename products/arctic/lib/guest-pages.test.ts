import { describe, expect, it } from "vitest";
import { isGuestPage } from "./guest-pages";

describe("isGuestPage", () => {
  it("is true for booking, cancel and share pages", () => {
    expect(isGuestPage("/b/mo")).toBe(true);
    expect(isGuestPage("/b/cancel/abc")).toBe(true);
    expect(isGuestPage("/s/tok123")).toBe(true);
  });
  it("is false for the app's own pages", () => {
    for (const p of ["/", "/m/m_1", "/settings", "/booking", "/search", "/signin", "/bookings"]) {
      expect(isGuestPage(p)).toBe(false);
    }
  });
});
