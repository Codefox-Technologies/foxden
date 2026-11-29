import { afterEach, describe, expect, it } from "vitest";
import type { AdminGatewayStatus } from "../src/ai/core.ts";
import {
  forgetGatewayStatus,
  gatewayNotReady,
  gatewayReadiness,
  gatewayReady,
  gatewayStatus,
} from "../src/ai/gateway-status.ts";
import * as ai from "../src/ai/index.ts";
import { signBody, signedGatewayPayload } from "../src/contracts/hmac.ts";

/**
 * The suite's one AI readiness check: a product draws an AI control only when Admin's gateway would serve
 * the call now, not merely when Admin is connected. A fresh install is connected with no vendor key in Admin.
 */
const ORIGIN = "http://admin.test";
const SECRET = "s".repeat(40);
const signRequest = (ts: string, app: string, path: string, body: string) => signBody(signedGatewayPayload(ts, app, path, body), SECRET);

const status = (over: { fast?: boolean; best?: boolean; limit?: AdminGatewayStatus["limit"] } = {}): AdminGatewayStatus => ({
  v: 1,
  limit: over.limit ?? { allowed: true },
  limits: { enabled: true, dailyCallLimit: 500, dailyCalls: 0, monthlySpendLimitUsd: null, monthlySpendUsd: 0, configured: false },
  tiers: [
    { tier: "fast", model: "m-fast", configured: over.fast ?? true },
    { tier: "best", model: "m-best", configured: over.best ?? true },
  ],
  transcription: [],
});

const answering = (res: () => Response) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return res(); }) as unknown as typeof fetch;
  return { calls, fetchImpl };
};
const json = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code });

afterEach(() => forgetGatewayStatus());

describe("gatewayStatus", () => {
  it("signs { v: 1 } as the calling app on /api/llm/status and keeps the answer for 30 s, per app", async () => {
    const { calls, fetchImpl } = answering(() => json(status()));
    const first = await gatewayStatus({ origin: `${ORIGIN}/`, app: "pampas", signRequest, fetchImpl });
    await gatewayStatus({ origin: ORIGIN, app: "pampas", signRequest, fetchImpl });
    expect(first).toEqual({ reached: true, origin: ORIGIN, status: status() });
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe(`${ORIGIN}/api/llm/status`);
    const headers = call.init.headers as Record<string, string>;
    expect(headers["x-codefox-app"]).toBe("pampas");
    expect(headers["x-codefox-signature"]).toBe(signRequest(headers["x-codefox-timestamp"]!, "pampas", "/api/llm/status", String(call.init.body)));
    await gatewayStatus({ origin: ORIGIN, app: "cape", signRequest, fetchImpl });
    expect(calls).toHaveLength(2);
    await gatewayStatus({ origin: ORIGIN, app: "cape", signRequest, fetchImpl, fresh: true });
    expect(calls).toHaveLength(3);
  });

  it("checks made at once (a layout and its page) share one request", async () => {
    const { calls, fetchImpl } = answering(() => json(status()));
    const asks = [1, 2, 3].map(() => gatewayStatus({ origin: ORIGIN, app: "fennec", signRequest, fetchImpl }));
    const answers = await Promise.all(asks);
    expect(calls).toHaveLength(1);
    expect(answers.every((a) => a.reached)).toBe(true);
  });

  it("names why it has no answer, and never throws", async () => {
    const problem = async (res: () => Response) => {
      forgetGatewayStatus();
      const s = await gatewayStatus({ origin: ORIGIN, app: "pampas", signRequest, fetchImpl: answering(res).fetchImpl });
      return s.reached ? null : s.problem;
    };
    expect(await problem(() => new Response("<html>", { status: 404 }))).toBe("gateway_outdated");
    expect(await problem(() => json({ error: "bad_signature" }, 401))).toBe("gateway_refused");
    expect(await problem(() => new Response("", { status: 502 }))).toBe("gateway_unreachable");
    expect(await problem(() => json({ v: 1 }))).toBe("gateway_unreachable");
    expect(await problem(() => { throw new TypeError("fetch failed"); })).toBe("gateway_unreachable");
  });
});

describe("gatewayNotReady and gatewayReady", () => {
  const reached = (s: AdminGatewayStatus) => ({ reached: true as const, origin: ORIGIN, status: s });

  it("a fresh install: connected, but Admin holds no key for the tier", () => {
    expect(gatewayNotReady(reached(status({ fast: false, best: false })), "fast")).toBe("gateway_has_no_key");
  });

  it("answers per tier, and says Admin's own refusals", () => {
    expect(gatewayNotReady(reached(status({ best: false })), "fast")).toBeNull();
    expect(gatewayNotReady(reached(status({ best: false })), "best")).toBe("gateway_has_no_key");
    expect(gatewayNotReady(reached(status({ limit: { allowed: false, code: "app_disabled" } })), "fast")).toBe("gateway_app_disabled");
    expect(gatewayNotReady(reached(status({ limit: { allowed: false, code: "daily_call_limit_exceeded" } })), "fast")).toBe("gateway_limit_reached");
    expect(gatewayNotReady(null, "fast")).toBe("gateway_off");
    expect(gatewayNotReady({ reached: false, origin: ORIGIN, problem: "gateway_refused" }, "fast")).toBe("gateway_refused");
    expect(gatewayNotReady({ reached: false, origin: ORIGIN, problem: "gateway_outdated" }, "fast")).toBeNull();
  });

  it("asks nothing when Admin is not connected", async () => {
    const { calls, fetchImpl } = answering(() => json(status()));
    expect(await gatewayReadiness({ origin: null, app: "pampas", signRequest, fetchImpl, tier: "fast" })).toBe("gateway_off");
    expect(await gatewayReady({ origin: "", app: "pampas", signRequest, fetchImpl, tier: "fast" })).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("is ready only when the status says the tier would be served", async () => {
    expect(await gatewayReady({ origin: ORIGIN, app: "pampas", signRequest, fetchImpl: answering(() => json(status())).fetchImpl, tier: "best" })).toBe(true);
    forgetGatewayStatus();
    expect(await gatewayReady({ origin: ORIGIN, app: "pampas", signRequest, fetchImpl: answering(() => json(status({ best: false }))).fetchImpl, tier: "best" })).toBe(false);
  });

  it("is on the shared AI surface", () => {
    expect(typeof ai.gatewayReady).toBe("function");
    expect(typeof ai.gatewayReadiness).toBe("function");
    expect(typeof ai.gatewayStatus).toBe("function");
  });
});
