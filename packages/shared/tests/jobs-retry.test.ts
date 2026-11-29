import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MAX_EXPONENT, OUTBOX_RETRY, retryAfterOf, retryDelayMs, type RetryPolicy } from "../src/jobs/retry.ts";

/**
 * The retry schedules the suite runs, pinned by value: each product passes its
 * policy and these say what it means. `jobs-retry.int.test.ts` holds the SQL
 * form (`retry-sql.ts`) to the same numbers against a real Postgres.
 */

const MIN = 60_000;
const mid = () => 0.5;

describe("retryDelayMs", () => {
  it("keeps the shared outbox's default schedule: 2^attempts minutes", () => {
    expect([1, 2, 3, 4, 5, 6].map((n) => retryDelayMs(OUTBOX_RETRY, n) / MIN)).toEqual([2, 4, 8, 16, 32, 64]);
    expect(OUTBOX_RETRY.maxAttempts).toBe(5);
  });

  it("gives Fennec's and Cape's AI schedule: n² minutes, at most an hour", () => {
    const quadratic: RetryPolicy = { baseMs: MIN, growth: "quadratic", capMs: 60 * MIN };
    expect([1, 2, 3, 4, 5, 6, 7, 8, 20].map((n) => retryDelayMs(quadratic, n) / MIN)).toEqual([
      1, 4, 9, 16, 25, 36, 49, 60, 60,
    ]);
  });

  it("gives Culpeo's Slack schedule: 1 s doubling to 5 min, ±20%, never past the cap, Retry-After when longer", () => {
    const slack: RetryPolicy = { baseMs: 1_000, capMs: 5 * MIN, jitter: 0.2, honourRetryAfter: true };
    expect(retryDelayMs(slack, 1, { random: mid })).toBe(1_000);
    expect(retryDelayMs(slack, 2, { random: mid })).toBe(2_000);
    expect(retryDelayMs(slack, 5, { random: mid })).toBe(16_000);
    expect(retryDelayMs(slack, 1, { random: () => 0 })).toBe(800);
    expect(retryDelayMs(slack, 1, { random: () => 1 })).toBe(1_200);
    expect(retryDelayMs(slack, 30, { random: () => 1 })).toBe(5 * MIN);
    expect(retryDelayMs(slack, 30, { random: () => 0 })).toBe(5 * MIN * 0.8);
    expect(retryDelayMs(slack, 1, { retryAfterMs: 45_000, random: mid })).toBe(45_000);
    // Retry-After is the server's word and is not cut by the cap.
    expect(retryDelayMs(slack, 1, { retryAfterMs: 10 * MIN, random: mid })).toBe(10 * MIN);
  });

  it("ignores Retry-After unless the policy honours it", () => {
    expect(retryDelayMs(OUTBOX_RETRY, 1, { retryAfterMs: 60 * MIN })).toBe(2 * MIN);
  });

  it("reads an attempt below one as the first, and an uncapped policy stays finite", () => {
    expect(retryDelayMs(OUTBOX_RETRY, 0)).toBe(2 * MIN);
    expect(retryDelayMs(OUTBOX_RETRY, -3)).toBe(2 * MIN);
    expect(retryDelayMs(OUTBOX_RETRY, 10_000)).toBe(2 * MIN * 2 ** MAX_EXPONENT);
    expect(Number.isFinite(retryDelayMs(OUTBOX_RETRY, 10_000))).toBe(true);
  });

  it("takes a Retry-After from a thrown error, and nothing else", () => {
    expect(retryAfterOf(Object.assign(new Error("429"), { retryAfterMs: 30_000 }))).toBe(30_000);
    expect(retryAfterOf(new Error("boom"))).toBe(0);
    expect(retryAfterOf({ retryAfterMs: "30" })).toBe(0);
    expect(retryAfterOf({ retryAfterMs: -1 })).toBe(0);
    expect(retryAfterOf({ retryAfterMs: Infinity })).toBe(0);
    expect(retryAfterOf(undefined)).toBe(0);
  });
});

describe("retry.ts stays dependency-free", () => {
  it("imports nothing, so a plain-Node worker or Pulse's API can load it", () => {
    for (const file of ["retry.ts", "every.ts"]) {
      const source = readFileSync(new URL(`../src/jobs/${file}`, import.meta.url), "utf8");
      expect(source, file).not.toMatch(/^\s*import\s(?!type\b)/m);
    }
  });
});
