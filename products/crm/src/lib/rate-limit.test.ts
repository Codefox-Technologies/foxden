import { afterEach, describe, expect, it, vi } from "vitest";
import { rateLimit } from "./rate-limit";

afterEach(() => vi.useRealTimers());

// Module state persists across tests in a file, so each test uses a fresh key.

describe("rateLimit", () => {
  it("allows up to the limit then blocks within the window", () => {
    const key = `rl-${Math.random()}`;
    for (let i = 0; i < 3; i++) expect(rateLimit(key, 3, 60_000)).toBe(true);
    expect(rateLimit(key, 3, 60_000)).toBe(false);
  });
});
