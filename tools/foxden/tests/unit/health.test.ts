/**
 * `adapters/health.ts` — the one probe `restart` and `status` share, and the
 * settle loop `restart` and `init` gate on. Driven by hand: a scripted fetch, a
 * counting clock, a sleep that only advances it.
 */
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { isHealthy, probeHealth, probeReachable, waitHealthy } from "../../src/adapters/health.ts";

const URL = "http://127.0.0.1:3000/api/health";

function answering(bodies: Array<Record<string, unknown> | "down" | "throw" | "not-json">): typeof fetch {
  const queue = [...bodies];
  return (async () => {
    const next = queue.shift() ?? "down";
    if (next === "throw") throw new TypeError("fetch failed");
    if (next === "down") return { ok: false, status: 503, json: async () => ({}) } as unknown as Response;
    if (next === "not-json") return { ok: true, status: 200, json: async () => { throw new SyntaxError("nope"); } } as unknown as Response;
    return { ok: true, status: 200, json: async () => next } as unknown as Response;
  }) as unknown as typeof fetch;
}

describe("probeHealth", () => {
  test("ok with the version field as a string; ok with null when it is not one", async () => {
    expect(await probeHealth(answering([{ version: "abc123" }]), URL, 100, "version")).toEqual({ ok: true, version: "abc123", body: { version: "abc123" } });
    expect(await probeHealth(answering([{ version: 7 }]), URL, 100, "version")).toEqual({ ok: true, version: null, body: { version: 7 } });
    expect(await probeHealth(answering([{}]), URL, 100, "version")).toEqual({ ok: true, version: null, body: {} });
  });

  test("a non-2xx, a throw and a body that is not JSON are all `ok: false` — never a throw", async () => {
    for (const answer of ["down", "throw", "not-json"] as const) {
      expect(await probeHealth(answering([answer]), URL, 100, "version")).toEqual({ ok: false, version: null, body: null });
    }
  });
});

describe("probeReachable", () => {
  test("2xx is reachable whatever the body; a non-2xx or a throw is not", async () => {
    expect(await probeReachable(answering(["not-json"]), URL, 100)).toBe(true);
    expect(await probeReachable(answering([{ ok: true }]), URL, 100)).toBe(true);
    expect(await probeReachable(answering(["down"]), URL, 100)).toBe(false);
    expect(await probeReachable(answering(["throw"]), URL, 100)).toBe(false);
  });
});

describe("isHealthy", () => {
  test("a 2xx whose body says ok: true, and nothing else", () => {
    expect(isHealthy({ ok: true, version: null, body: { ok: true } })).toBe(true);
    // A 200 from something that is not the product: a proxy page, a placeholder.
    expect(isHealthy({ ok: true, version: null, body: {} })).toBe(false);
    expect(isHealthy({ ok: true, version: null, body: { ok: "true" } })).toBe(false);
    expect(isHealthy({ ok: true, version: null, body: null })).toBe(false);
    expect(isHealthy({ ok: false, version: null, body: null })).toBe(false);
  });
});

describe("waitHealthy", () => {
  function clock() {
    let now = 0;
    return { now: () => now, sleep: async (ms: number) => void (now += ms) };
  }

  test("ends on `consecutive` answers in a row, naming each attempt before its probe", async () => {
    const c = clock();
    const attempts: number[] = [];
    const r = await waitHealthy(answering([{ ok: true, v: "1" }, { ok: true, v: "2" }]), URL, "v", {
      consecutive: 2,
      intervalMs: 3000,
      timeoutMs: 90_000,
      fetchTimeoutMs: 100,
      ...c,
      onAttempt: (n) => attempts.push(n),
    });
    expect(r).toEqual({ healthy: true, version: "2", elapsedMs: 3000 });
    expect(attempts).toEqual([1, 2]);
  });

  test("a failure resets the streak: ok, down, ok, ok is four attempts, not three", async () => {
    const c = clock();
    const r = await waitHealthy(answering([{ ok: true, v: "1" }, "down", { ok: true, v: "1" }, { ok: true, v: "1" }]), URL, "v", {
      consecutive: 2,
      intervalMs: 1000,
      timeoutMs: 90_000,
      fetchTimeoutMs: 100,
      ...c,
    });
    expect(r).toEqual({ healthy: true, version: "1", elapsedMs: 3000 });
  });

  test("a service that never answers runs the clock out: not healthy, the last version", async () => {
    const c = clock();
    const attempts: number[] = [];
    const r = await waitHealthy(answering([]), URL, "v", {
      consecutive: 2,
      intervalMs: 3000,
      timeoutMs: 9000,
      fetchTimeoutMs: 100,
      ...c,
      onAttempt: (n) => attempts.push(n),
    });
    expect(r).toEqual({ healthy: false, version: null, elapsedMs: 9000 });
    expect(attempts).toEqual([1, 2, 3, 4]);
  });

  test("a 200 without `ok: true` is a miss, so it never counts toward the streak", async () => {
    const c = clock();
    const r = await waitHealthy(answering([{ v: "1" }, { v: "1" }, { ok: false, v: "1" }]), URL, "v", {
      consecutive: 2,
      intervalMs: 1000,
      timeoutMs: 2000,
      fetchTimeoutMs: 100,
      ...c,
    });
    expect(r.healthy).toBe(false);
  });
});
