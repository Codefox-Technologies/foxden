import { describe, expect, it } from "vitest";
import { forgetGatewayStatus } from "@codefox/shared/ai";
import { signedGatewayPayload, verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { parseEnv } from "@/lib/config/env";
import { llmClient } from "./client";
import { AI_OFF, aiBootWarnings, aiMode } from "./mode";
import { aiOn, aiReady, aiStatus } from "./status";

/**
 * Library's AI connection under the suite's one AI rule (AGENTS.md): Admin's gateway when Admin is connected, by tier
 * with no model and with the asker named; off when it is not. A retired vendor key left in `.env` is named and never
 * used. Admin is a recording fetch that checks what it would check: the gateway's signature with the feed secret Admin
 * holds as FEED_SECRET_LIBRARY.
 */

const base = { DATABASE_URL: "postgres://x/y", BASE_URL: "https://library.example.test", APP_SECRET: "a-secret-of-at-least-thirty-two-characters" };
const FEED = "library-feed-secret-of-at-least-32-characters";
const ADMIN = "https://admin.example.test";
const leftover = { ANTHROPIC_API_KEY: "sk-ant-own-key", AI_MODEL_FAST: "claude-fast-own", AI_MODEL_BEST: "claude-best-own" };

interface Seen {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  raw: string;
}

function recorder(answer: (url: string) => unknown) {
  const seen: Seen[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const raw = String(init.body);
    seen.push({ url, headers: Object.fromEntries(new Headers(init.headers).entries()), body: JSON.parse(raw), raw });
    return new Response(JSON.stringify(answer(url)), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { seen, fetchImpl };
}

const gatewayAnswer = { v: 2, text: "From the gateway.", provider: "anthropic", model: "routed-by-admin", usage: { inputTokens: 10, outputTokens: 4, cacheWriteTokens: 0, cacheReadTokens: 0 }, latencyMs: 12 };

describe("Library's AI connection", () => {
  it("gateway: with Admin connected, a call goes to Admin as library, signed, by tier with no model, naming the asker", async () => {
    const e = parseEnv({ ...base, CODEFOX_AUTH_ORIGIN: ADMIN, CODEFOX_AUTH_FEED_SECRET: FEED });
    expect(aiMode(e)).toBe("gateway");
    const { seen, fetchImpl } = recorder(() => gatewayAnswer);
    const ai = llmClient({ id: "usr_ada" }, { env: e, fetchImpl });
    expect(ai.configured).toBe(true);
    expect(await ai.complete({ system: "s", user: "What is our refund policy?", maxTokens: 1200, tier: "best" })).toBe("From the gateway.");
    expect(await ai.complete({ system: "s", user: "rewrite", maxTokens: 100, tier: "fast" })).toBe("From the gateway.");

    expect(seen.map((s) => s.url)).toEqual([`${ADMIN}/api/llm/complete`, `${ADMIN}/api/llm/complete`]);
    for (const s of seen) {
      expect(s.body).not.toHaveProperty("model");
      expect(s.body.externalUserId).toBe("usr_ada");
      expect(s.headers["x-codefox-app"]).toBe("library");
      expect(verifySignature(signedGatewayPayload(s.headers["x-codefox-timestamp"]!, "library", "/api/llm/complete", s.raw), FEED, s.headers["x-codefox-signature"]!)).toBe(true);
    }
    expect(seen.map((s) => s.body.tier)).toEqual(["best", "fast"]);
    expect(aiStatus(e, {})).toEqual({ mode: "gateway", gateway: ADMIN, ignoredKeys: [], offWords: null });
  });

  it("gateway: the apex names Admin's origin, but only the feed secret connects it", () => {
    expect(aiMode(parseEnv({ ...base, CODEFOX_APEX: "codefox.example.test" }))).toBe("off");
    const e = parseEnv({ ...base, CODEFOX_APEX: "codefox.example.test", CODEFOX_AUTH_FEED_SECRET: FEED });
    expect(aiStatus(e, {})).toMatchObject({ mode: "gateway", gateway: "https://admin.codefox.example.test" });
  });

  it("gateway: a leftover vendor key and models are never sent, never a fallback, and named at boot", async () => {
    const raw = { ...base, CODEFOX_AUTH_ORIGIN: ADMIN, CODEFOX_AUTH_FEED_SECRET: FEED, ...leftover };
    const e = parseEnv(raw);
    expect(e).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(aiMode(e)).toBe("gateway");
    expect(aiStatus(e, raw).ignoredKeys).toEqual(["ANTHROPIC_API_KEY", "AI_MODEL_FAST", "AI_MODEL_BEST"]);
    const [warning] = aiBootWarnings(raw);
    expect(warning).toBe("AI goes only through Codefox Admin's gateway: ANTHROPIC_API_KEY, AI_MODEL_FAST, AI_MODEL_BEST are no longer read. Remove them from .env");
    expect(warning).not.toContain(leftover.ANTHROPIC_API_KEY);
    const { seen, fetchImpl } = recorder(() => gatewayAnswer);
    await llmClient({ id: "usr_ada" }, { env: e, fetchImpl }).complete({ system: "s", user: "u", maxTokens: 10, tier: "best" });
    expect(seen.map((s) => new URL(s.url).origin)).toEqual([ADMIN]);
    expect(seen[0]!.raw).not.toContain(leftover.ANTHROPIC_API_KEY);
    expect(seen[0]!.headers["x-api-key"]).toBeUndefined();
  });

  it("a leftover vendor key never routes around Admin's gateway: without Admin, it boots, turns nothing on and reaches no vendor", async () => {
    const raw = { ...base, ...leftover, AI_API_KEY: "sk-proj-leftover", AI_EMBED_API_KEY: "e", AI_EMBED_MODEL: "m" };
    const e = parseEnv(raw);
    expect(aiMode(e)).toBe("off");
    expect(aiOn(e)).toBe(false);
    expect(aiStatus(e, raw)).toEqual({ mode: "off", gateway: null, ignoredKeys: ["AI_API_KEY", "ANTHROPIC_API_KEY", "AI_MODEL_FAST", "AI_MODEL_BEST", "AI_EMBED_API_KEY", "AI_EMBED_MODEL"], offWords: AI_OFF });
    expect(aiBootWarnings(raw)).toHaveLength(1);
    const { seen, fetchImpl } = recorder(() => ({}));
    const ai = llmClient({ id: "usr_ada" }, { env: e, fetchImpl });
    expect(ai.configured).toBe(false);
    await expect(ai.complete({ system: "s", user: "u", maxTokens: 10, tier: "best" })).rejects.toThrow("no_ai_provider_configured");
    expect(seen).toEqual([]);
  });

  it("off: without Admin, nothing is called, and the screen says how to turn it on", async () => {
    const e = parseEnv(base);
    expect(aiMode(e)).toBe("off");
    expect(aiOn(e)).toBe(false);
    expect(aiStatus(e, {})).toEqual({ mode: "off", gateway: null, ignoredKeys: [], offWords: AI_OFF });
    expect(aiBootWarnings(base)).toEqual([]);
    expect(AI_OFF).toBe("AI is off on this server. Whoever looks after the server turns it on by connecting it to Foxden Admin.");
    expect(AI_OFF).not.toMatch(/ANTHROPIC_API_KEY|AI_API_KEY|AI_MODEL|\u2014/);
    const { seen, fetchImpl } = recorder(() => gatewayAnswer);
    const ai = llmClient({ id: "usr_ada" }, { env: e, fetchImpl });
    expect(ai.configured).toBe(false);
    await expect(ai.complete({ system: "s", user: "u", maxTokens: 10, tier: "best" })).rejects.toThrow("no_ai_provider_configured");
    expect(seen).toEqual([]);
  });

  it("ready: an AI control is drawn only when Admin's gateway would serve the tier now, asked signed as library", async () => {
    const status = (best: boolean) => ({
      v: 1,
      limit: { allowed: true },
      limits: { enabled: true, dailyCallLimit: 100, dailyCalls: 0, monthlySpendLimitUsd: null, monthlySpendUsd: 0, configured: false },
      tiers: [{ tier: "fast", model: "m-fast", configured: true }, { tier: "best", model: "m-best", configured: best }],
      transcription: [],
    });
    forgetGatewayStatus();
    const off = recorder(() => status(true));
    expect(await aiReady("best", { env: parseEnv(base), fetchImpl: off.fetchImpl })).toBe(false);
    expect(off.seen).toEqual([]);

    const e = parseEnv({ ...base, CODEFOX_AUTH_ORIGIN: ADMIN, CODEFOX_AUTH_FEED_SECRET: FEED });
    // A fresh install: connected, but Admin holds no key for the tier.
    const fresh = recorder(() => status(false));
    expect(await aiReady("best", { env: e, fetchImpl: fresh.fetchImpl })).toBe(false);
    forgetGatewayStatus();
    const keyed = recorder(() => status(true));
    expect(await aiReady("best", { env: e, fetchImpl: keyed.fetchImpl })).toBe(true);
    const [s] = keyed.seen;
    expect(s!.url).toBe(`${ADMIN}/api/llm/status`);
    expect(s!.headers["x-codefox-app"]).toBe("library");
    expect(verifySignature(signedGatewayPayload(s!.headers["x-codefox-timestamp"]!, "library", "/api/llm/status", s!.raw), FEED, s!.headers["x-codefox-signature"]!)).toBe(true);
    forgetGatewayStatus();
  });
});
