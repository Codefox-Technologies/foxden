import { beforeEach, describe, expect, it, vi } from "vitest";
import { signBody, signedGatewayPayload, verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { adminGatewayBackend } from "@codefox/shared/ai/index.ts";
import type { CompletionRequest } from "@codefox/shared/ai/index.ts";
import { DEFAULT_LIMITS, type AppLimits } from "@/modules/llm/limits";
import { priceUsage } from "@/modules/llm/pricing";

/**
 * ADMIN-30 — evidence for the gateway's usage limits under real request
 * shapes: allowed calls, a reached ceiling, a disabled app, provider failures,
 * retries, and **simultaneous requests**.
 *
 * Unlike `route.test.ts`, which stubs each DB read with a fixed value, these
 * tests give the real route an in-memory meter with the same semantics as the
 * SQL behind it — `usageEnforcementSnapshot` counts every row started in the
 * last 24h whatever its status, and sums `cost_micro_usd` treating NULL (a
 * `started` or `failed` row) as 0; `beginUsage` refuses a duplicate
 * `(app, request_id)`; `finishUsage` prices with the real `priceUsage`. Every
 * fake DB call yields a macrotask first, as a real round-trip would, so
 * concurrent requests interleave the way they do in production. Only the
 * provider is a double.
 *
 * Two tests are marked KNOWN RACE: they pin today's measured over-spend, not
 * the behaviour anyone wants. A fix that makes the check-then-spend atomic
 * should flip them — deliberately, in the same PR.
 */

const SECRET = "recall-secret-at-least-32-chars-long";
const GATEWAY_PATH = "/api/llm/complete";

vi.mock("@/config/env", () => ({
  feedSecretFor: (app: string) => (app === "recall" ? SECRET : null),
  providerCredentials: () => ({ apiKey: "sk-test", baseUrl: "https://api.anthropic.test" }),
  verifyFeedSignature: (_app: string, payload: string, header: string | null) =>
    verifySignature(payload, SECRET, header),
}));

vi.mock("@/db/client", () => ({ db: {} }));

interface MeterRow {
  app: string;
  requestId: string;
  model: string;
  status: "started" | "succeeded" | "failed";
  costMicroUsd: number | null;
  errorCode: string | null;
}

const meter = vi.hoisted(() => ({
  rows: [] as MeterRow[],
  limits: null as AppLimits | null,
}));

/** One real DB round-trip's worth of yielding. */
const roundTrip = () => new Promise<void>((resolve) => setImmediate(resolve));

vi.mock("@/modules/llm/queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/queries")>();
  return {
    ...actual,
    usageEnforcementSnapshot: async (_db: unknown, app: string) => {
      await roundTrip();
      const mine = meter.rows.filter((row) => row.app === app);
      return {
        dailyCalls: mine.length,
        monthlySpendMicroUsd: mine.reduce((sum, row) => sum + (row.costMicroUsd ?? 0), 0),
      };
    },
  };
});

vi.mock("@/modules/llm/limits", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/limits")>();
  return {
    ...actual,
    resolveAppLimits: async () => {
      await roundTrip();
      return meter.limits ?? actual.DEFAULT_LIMITS;
    },
  };
});

vi.mock("@/modules/llm/policy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/policy")>();
  return {
    ...actual,
    resolveRouting: async (_db: unknown, app: never, tier: never) => {
      await roundTrip();
      return actual.defaultRouting(app, tier);
    },
  };
});

vi.mock("@/modules/llm/usage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/usage")>();
  const { priceUsage: price } = await import("@/modules/llm/pricing");
  return {
    ...actual,
    beginUsage: async (_db: unknown, input: { app: string; requestId: string; model: string }) => {
      await roundTrip();
      if (meter.rows.some((row) => row.app === input.app && row.requestId === input.requestId)) {
        throw new actual.DuplicateUsageRequestError(input.requestId);
      }
      meter.rows.push({
        app: input.app,
        requestId: input.requestId,
        model: input.model,
        status: "started",
        costMicroUsd: null,
        errorCode: null,
      });
      return { id: String(meter.rows.length - 1) };
    },
    finishUsage: async (
      _db: unknown,
      handle: { id: string },
      model: string,
      result:
        | { status: "succeeded"; usage: Parameters<typeof price>[1]; providerCostMicroUsd?: number }
        | { status: "failed"; errorCode: string },
    ) => {
      await roundTrip();
      const row = meter.rows[Number(handle.id)]!;
      if (result.status === "succeeded") {
        row.status = "succeeded";
        row.costMicroUsd = price(model, result.usage)?.costMicroUsd ?? result.providerCostMicroUsd ?? null;
      } else {
        row.status = "failed";
        row.errorCode = result.errorCode;
      }
    },
  };
});

const USAGE = { inputTokens: 1000, outputTokens: 500, cacheWriteTokens: 0, cacheReadTokens: 0 };
/** What one call above costs on `fast` (claude-haiku-4-5), priced by the real table. */
const CALL_COST = priceUsage("claude-haiku-4-5", USAGE)!.costMicroUsd;

const provider = vi.hoisted(() => ({
  calls: 0,
  /** When set, every provider call waits on it — "all of these are in flight". */
  gate: null as Promise<void> | null,
  failWith: null as Error | null,
}));

vi.mock("@/modules/llm/service", () => ({
  completeWithProvider: async () => {
    provider.calls += 1;
    if (provider.gate) await provider.gate;
    await roundTrip();
    if (provider.failWith) throw provider.failWith;
    return { text: "ok", usage: USAGE, latencyMs: 5 };
  },
}));

const { POST } = await import("./route");

let seq = 0;

function signedRequest(requestId = `req-${++seq}`): Request {
  const raw = JSON.stringify({ v: 2, system: "s", user: "u", maxTokens: 100, tier: "fast", requestId });
  const timestamp = Math.floor(Date.now() / 1000).toString();
  return new Request(`https://admin.test${GATEWAY_PATH}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-codefox-app": "recall",
      "x-codefox-timestamp": timestamp,
      "x-codefox-signature": signBody(signedGatewayPayload(timestamp, "recall", GATEWAY_PATH, raw), SECRET),
    },
    body: raw,
  });
}

function setLimits(overrides: Partial<AppLimits>) {
  meter.limits = { ...DEFAULT_LIMITS, configured: true, ...overrides };
}

/** Pre-fill the meter as if `count` earlier calls already succeeded. */
function seedCalls(count: number, costEach: number | null = null) {
  for (let i = 0; i < count; i++) {
    meter.rows.push({
      app: "recall",
      requestId: `seed-${i}`,
      model: "claude-haiku-4-5",
      status: "succeeded",
      costMicroUsd: costEach,
      errorCode: null,
    });
  }
}

/** Hold every provider call open until the returned release is called. */
function holdProvider(): () => void {
  let release!: () => void;
  provider.gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return release;
}

/** Let every request started so far run as far as it can before the gate. */
async function settle() {
  for (let i = 0; i < 50; i++) await roundTrip();
}

/** Fire `n` requests at once, hold them all at the provider, then release. */
async function burst(n: number) {
  const release = holdProvider();
  const pending = Array.from({ length: n }, () => POST(signedRequest()));
  await settle();
  const inFlight = provider.calls;
  release();
  const responses = await Promise.all(pending);
  return { inFlight, statuses: responses.map((r) => r.status) };
}

const spent = () => meter.rows.reduce((sum, row) => sum + (row.costMicroUsd ?? 0), 0);

beforeEach(() => {
  meter.rows = [];
  meter.limits = null;
  provider.calls = 0;
  provider.gate = null;
  provider.failWith = null;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("ADMIN-30 — allowed requests are metered at the real rate", () => {
  it("an allowed call reaches the provider once and leaves one priced, succeeded row", async () => {
    const res = await POST(signedRequest());
    expect(res.status).toBe(200);
    expect(provider.calls).toBe(1);
    expect(meter.rows).toEqual([
      expect.objectContaining({ status: "succeeded", model: "claude-haiku-4-5", costMicroUsd: CALL_COST }),
    ]);
    // 1000 in × $1/MTok + 500 out × $5/MTok = $0.0035.
    expect(CALL_COST).toBe(3500);
  });
});

describe("ADMIN-30 — a reached limit, sequentially", () => {
  it("the daily ceiling admits exactly `limit` calls and refuses the next before the provider", async () => {
    setLimits({ dailyCallLimit: 3 });
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await POST(signedRequest())).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    expect(provider.calls).toBe(3);
    // A refusal writes no meter row — it costs one read, not a `started` row.
    expect(meter.rows).toHaveLength(3);
  });

  it("the spend cap lets the crossing call through: sequential overshoot is at most one call", async () => {
    // $0.01 cap, $0.0035 a call: calls 1-3 start under the cap, call 3 ends at
    // $0.0105, call 4 is refused.
    setLimits({ monthlySpendLimitMicroUsd: 10_000 });
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await POST(signedRequest())).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    expect(spent()).toBe(3 * CALL_COST);
    expect(spent() - 10_000).toBe(500); // over by part of one call, never more
  });

  it("a disabled app is refused 403 whatever its numbers, before routing or the provider", async () => {
    setLimits({ enabled: false });
    const res = await POST(signedRequest());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "app_disabled" });
    expect(provider.calls).toBe(0);
    expect(meter.rows).toHaveLength(0);
  });
});

describe("ADMIN-30 — provider failures", () => {
  it("a vendor refusal is a 502 carrying its code, a failed row with no cost, and still one daily call", async () => {
    setLimits({ dailyCallLimit: 2 });
    provider.failWith = new Error("anthropic_529:overloaded_error");

    const first = await POST(signedRequest());
    expect(first.status).toBe(502);
    expect(await first.json()).toEqual({ error: "anthropic_529:overloaded_error" });
    expect(meter.rows[0]).toMatchObject({ status: "failed", costMicroUsd: null, errorCode: "anthropic_529:overloaded_error" });

    // Failed calls count against the daily ceiling: two failures use it up.
    await POST(signedRequest());
    provider.failWith = null;
    const third = await POST(signedRequest());
    expect(third.status).toBe(429);
    expect(provider.calls).toBe(2);
    // …but contribute nothing to spend. If the vendor billed for a call that
    // then failed or timed out here, that spend is invisible to the cap.
    expect(spent()).toBe(0);
  });

  it("a timeout or transport error is reduced to upstream_error, never its message", async () => {
    provider.failWith = new Error("The operation was aborted due to timeout");
    const res = await POST(signedRequest());
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "upstream_error" });
    expect(meter.rows[0]).toMatchObject({ status: "failed", errorCode: "upstream_error" });
  });
});

describe("ADMIN-30 — retries", () => {
  it("an exact replay (same request id) is refused 409 and never reaches the provider twice", async () => {
    expect((await POST(signedRequest("same-id"))).status).toBe(200);
    const replay = await POST(signedRequest("same-id"));
    expect(replay.status).toBe(409);
    expect(await replay.json()).toEqual({ error: "duplicate_request" });
    expect(provider.calls).toBe(1);
    expect(meter.rows).toHaveLength(1);
  });

  it("simultaneous replays of one request id reach the provider once", async () => {
    const release = holdProvider();
    const pending = Array.from({ length: 5 }, () => POST(signedRequest("same-id")));
    await settle();
    release();
    const statuses = (await Promise.all(pending)).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409, 409, 409, 409]);
    expect(provider.calls).toBe(1);
  });

  it("a retry after a provider failure must carry a NEW request id: the old one is spent", async () => {
    provider.failWith = new Error("anthropic_500");
    expect((await POST(signedRequest("flaky"))).status).toBe(502);
    provider.failWith = null;
    expect((await POST(signedRequest("flaky"))).status).toBe(409);
    expect((await POST(signedRequest("flaky-retry"))).status).toBe(200);
  });

  it("the shared client mints a fresh request id per call, so a product-side retry is a new billable call", async () => {
    const backend = gatewayClient();
    await backend.complete(REQUEST);
    await backend.complete(REQUEST);
    expect(provider.calls).toBe(2);
    expect(new Set(meter.rows.map((row) => row.requestId)).size).toBe(2);
  });
});

describe("ADMIN-30 — simultaneous requests (KNOWN RACE, flagged in the evidence doc)", () => {
  it("KNOWN RACE: the daily ceiling is checked before the meter row is written, so a burst overshoots it", async () => {
    // One call left today; twenty arrive together. Every one reads the
    // snapshot before any has inserted its `started` row.
    setLimits({ dailyCallLimit: 10 });
    seedCalls(9);
    const { inFlight, statuses } = await burst(20);
    expect(inFlight).toBe(20);
    expect(statuses.filter((s) => s === 200)).toHaveLength(20);
    expect(meter.rows).toHaveLength(29); // ceiling 10, recorded 29: +19
  });

  it("the daily race window closes at the insert: a request arriving after others have started is counted", async () => {
    // Contrast with the burst above. Ten calls, staggered so no two overlap,
    // are all still in flight (their rows are `started`, cost unknown); an
    // eleventh sees all ten and is refused.
    setLimits({ dailyCallLimit: 10 });
    const release = holdProvider();
    const first = Array.from({ length: 10 }, (_, i) => i).map(async (i) => {
      // Staggered by a settle each, so none overlaps another's check-to-insert gap.
      for (let t = 0; t < i * 10; t++) await roundTrip();
      return POST(signedRequest());
    });
    await settle();
    for (let t = 0; t < 120; t++) await roundTrip();
    const late = await POST(signedRequest());
    expect(late.status).toBe(429);
    release();
    expect((await Promise.all(first)).map((r) => r.status)).toEqual(Array(10).fill(200));
  });

  it("KNOWN RACE: an in-flight call counts nothing toward the spend cap until it finishes, so every call started under the cap runs", async () => {
    // $0.01 cap, $0.0035 a call. Sequentially this admits 3 calls (above).
    // Twenty at once all see $0 spent.
    setLimits({ monthlySpendLimitMicroUsd: 10_000 });
    const { inFlight, statuses } = await burst(20);
    expect(inFlight).toBe(20);
    expect(statuses.every((s) => s === 200)).toBe(true);
    expect(spent()).toBe(20 * CALL_COST); // $0.07 against a $0.01 cap
    // After they land, the cap holds.
    expect((await POST(signedRequest())).status).toBe(429);
  });

  it("the spend window spans the whole provider call, not just the check: a late arrival still gets through", async () => {
    // One call in flight that will take the app over its cap. A second call
    // arriving afterwards — well outside any check-to-insert gap — is still
    // admitted, because the first's cost is not known until it returns.
    setLimits({ monthlySpendLimitMicroUsd: 3_000 });
    const release = holdProvider();
    const first = POST(signedRequest());
    await settle();
    expect(provider.calls).toBe(1);
    const second = POST(signedRequest());
    await settle();
    expect(provider.calls).toBe(2);
    release();
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
    expect(spent()).toBe(2 * CALL_COST);
  });
});

const REQUEST: CompletionRequest = { system: "s", user: "u", maxTokens: 100, tier: "fast" };

/** The shared client every product uses, wired straight to this route. */
function gatewayClient() {
  return adminGatewayBackend({
    baseUrl: "https://admin.test",
    app: "recall",
    signRequest: (ts, app, path, body) => signBody(signedGatewayPayload(ts, app, path, body), SECRET),
    fetchImpl: (async (url: string, init: RequestInit) => POST(new Request(url, init))) as typeof fetch,
  });
}

describe("ADMIN-30 — a refusal reaches the product as a code it can explain", () => {
  it("a disabled app surfaces as admin_403:app_disabled, not a bare admin_403", async () => {
    setLimits({ enabled: false });
    await expect(gatewayClient().complete(REQUEST)).rejects.toThrow(/^admin_403:app_disabled$/);
  });

  it("the daily ceiling and the spend cap stay distinguishable on the product side", async () => {
    setLimits({ dailyCallLimit: 1 });
    seedCalls(1);
    await expect(gatewayClient().complete(REQUEST)).rejects.toThrow(/^admin_429:daily_call_limit_exceeded$/);

    meter.rows = [];
    setLimits({ monthlySpendLimitMicroUsd: 1_000 });
    seedCalls(1, 1_000);
    await expect(gatewayClient().complete(REQUEST)).rejects.toThrow(
      /^admin_429:monthly_spend_limit_exceeded$/,
    );
  });

  it("a vendor failure's own code reaches the product after the gateway's status, colon and all", async () => {
    // the shared reader keeps a code with `:` parts (so that
    // `provider_not_configured:<vendor>` below is not flattened to a bare 503).
    // The vendor's code rides along with it; the status still says "the AI
    // provider failed, try again".
    provider.failWith = new Error("anthropic_529:overloaded_error");
    await expect(gatewayClient().complete(REQUEST)).rejects.toThrow(/^admin_502:anthropic_529:overloaded_error$/);
  });
});
