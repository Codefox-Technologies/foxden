import { afterEach, describe, expect, it, vi } from "vitest";
import { rateLimit, rateLimitInfo, rateLimitRefund } from "../src/http/rate-limit.ts";

/**
 * The in-process token bucket Corsac and Pampas both wear (their spec §6).
 * Merged from `products/corsac/lib/rate-limit.test.ts` and
 * `products/pampas/lib/rate-limit.test.ts` when the bucket became shared.
 */

const T0 = 1_700_000_000_000;

function clockAt(ms: number) {
  vi.spyOn(Date, "now").mockReturnValue(ms);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("rateLimit", () => {
  it("allows exactly max calls in a window, blocks the next", () => {
    clockAt(T0);
    for (let i = 0; i < 3; i++) {
      expect(rateLimit("t-allow", "203.0.113.1", { max: 3, windowMs: 60_000 })).toBe(true);
    }
    expect(rateLimit("t-allow", "203.0.113.1", { max: 3, windowMs: 60_000 })).toBe(false);
  });

  it("re-allows after the window has passed", () => {
    clockAt(T0);
    for (let i = 0; i < 2; i++) rateLimit("t-window", "203.0.113.1", { max: 2, windowMs: 60_000 });
    expect(rateLimit("t-window", "203.0.113.1", { max: 2, windowMs: 60_000 })).toBe(false);

    clockAt(T0 + 60_000); // a full window later the bucket is full again
    expect(rateLimit("t-window", "203.0.113.1", { max: 2, windowMs: 60_000 })).toBe(true);
    expect(rateLimit("t-window", "203.0.113.1", { max: 2, windowMs: 60_000 })).toBe(true);
    expect(rateLimit("t-window", "203.0.113.1", { max: 2, windowMs: 60_000 })).toBe(false);
  });

  it("isolates keys and buckets from each other", () => {
    clockAt(T0);
    expect(rateLimit("t-iso", "a", { max: 1, windowMs: 60_000 })).toBe(true);
    expect(rateLimit("t-iso", "a", { max: 1, windowMs: 60_000 })).toBe(false);
    expect(rateLimit("t-iso", "b", { max: 1, windowMs: 60_000 })).toBe(true); // other key untouched
    expect(rateLimit("t-iso2", "a", { max: 1, windowMs: 60_000 })).toBe(true); // other bucket untouched
  });
});

describe("rateLimitInfo", () => {
  it("counts remaining down to zero, then refuses with ok:false", () => {
    const opts = { max: 3, windowMs: 60_000 };
    expect(rateLimitInfo("info-countdown", "k", opts)).toMatchObject({ ok: true, limit: 3, remaining: 2 });
    expect(rateLimitInfo("info-countdown", "k", opts)).toMatchObject({ ok: true, limit: 3, remaining: 1 });
    expect(rateLimitInfo("info-countdown", "k", opts)).toMatchObject({ ok: true, limit: 3, remaining: 0 });
    const refused = rateLimitInfo("info-countdown", "k", opts);
    expect(refused.ok).toBe(false);
    expect(refused.remaining).toBe(0);
  });
});

describe("rateLimitRefund", () => {
  it("gives a consumed token back: consume → refuse → refund → consume allowed again", () => {
    const opts = { max: 1, windowMs: 3_600_000 };
    expect(rateLimitInfo("refund-cycle", "k", opts).ok).toBe(true);
    expect(rateLimitInfo("refund-cycle", "k", opts).ok).toBe(false);
    rateLimitRefund("refund-cycle", "k");
    expect(rateLimitInfo("refund-cycle", "k", opts).ok).toBe(true);
    expect(rateLimitInfo("refund-cycle", "k", opts).ok).toBe(false);
  });
});
