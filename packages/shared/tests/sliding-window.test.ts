import { afterEach, describe, expect, it, vi } from "vitest";
import { rateLimit } from "../src/http/sliding-window.ts";

describe("sliding-window rateLimit", () => {
  afterEach(() => vi.useRealTimers());

  it("allows `limit` hits per window, refuses the next, and frees a slot only as the oldest hit ages out", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const key = `k-${Math.random()}`;
    expect([1, 2, 3].map(() => rateLimit(key, 3, 1_000))).toEqual([true, true, true]);
    expect(rateLimit(key, 3, 1_000)).toBe(false);
    vi.setSystemTime(1_000_999);
    expect(rateLimit(key, 3, 1_000)).toBe(false);
    vi.setSystemTime(1_001_000);
    expect(rateLimit(key, 3, 1_000)).toBe(true);
  });

  it("keeps keys apart", () => {
    const a = `a-${Math.random()}`;
    const b = `b-${Math.random()}`;
    expect(rateLimit(a, 1, 60_000)).toBe(true);
    expect(rateLimit(a, 1, 60_000)).toBe(false);
    expect(rateLimit(b, 1, 60_000)).toBe(true);
  });
});
