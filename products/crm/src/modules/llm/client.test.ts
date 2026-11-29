import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signedGatewayPayload, verifySignature } from "@codefox/shared/contracts/hmac.ts";

const GATEWAY_PATH = "/api/llm/complete";

/** Retired AI keys a test may leave in the environment, and the apex gate. */
const AI_KEYS = ["ANTHROPIC_API_KEY", "AI_API_KEY", "AI_MODEL_FAST", "AI_MODEL_BEST", "CODEFOX_APEX"] as const;
const clearAiKeys = () => {
  for (const key of AI_KEYS) delete process.env[key];
};

// client.ts is server-only by design; vitest runs it in plain Node, where the
// real package throws on import to enforce that boundary. Neutralize it the
// same way a bundler's server-only alias does (see feed.test.ts).
vi.mock("server-only", () => ({}));

const FENNEC_SECRET = "fennec-test-secret-0123456789abcdef0123456789";
const RECALL_SECRET = "recall-test-secret-0123456789abcdef0123456789";

describe("llm client (Fennec's admin-gateway transport)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    process.env.CODEFOX_AUTH_ORIGIN = "https://auth.codefox.ai";
    process.env.CODEFOX_AUTH_FEED_SECRET = FENNEC_SECRET;
    clearAiKeys();
  });

  it("is unconfigured when the console isn't set up, and never throws constructing it", async () => {
    delete process.env.CODEFOX_AUTH_ORIGIN;
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    const { llmClient } = await import("./client");
    expect(llmClient().configured).toBe(false);
  });

  it("signs the exact raw request body it sends, verifiable with Fennec's own secret", async () => {
    let capturedBody = "";
    let capturedHeaders: Record<string, string> = {};

    const fetchStub = vi.fn(async (_url: string, init: RequestInit) => {
      capturedBody = init.body as string;
      capturedHeaders = init.headers as Record<string, string>;
      return new Response(
        JSON.stringify({
          v: 1,
          text: "ok",
          provider: "admin",
          model: "claude-sonnet-5",
          usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 },
          latencyMs: 10,
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchStub);

    const { llmClient } = await import("./client");
    const client = llmClient();
    expect(client.configured).toBe(true);
    expect(client.provider).toBe("admin");

    await client.complete({ system: "sys", user: "hi", maxTokens: 100, tier: "fast" });

    expect(fetchStub).toHaveBeenCalledOnce();
    const timestamp = capturedHeaders["x-codefox-timestamp"]!;
    const signature = capturedHeaders["x-codefox-signature"];
    expect(capturedHeaders["x-codefox-app"]).toBe("fennec");

    // Round-trip: verifying with the same secret and the same raw bytes
    // succeeds — this is what catches a raw-body-vs-re-serialized bug before
    // it ever reaches admin.
    const signedPayload = signedGatewayPayload(timestamp, "fennec", GATEWAY_PATH, capturedBody);
    expect(verifySignature(signedPayload, FENNEC_SECRET, signature ?? null)).toBe(true);

    // Domain separation: a signature minted for "fennec" must not verify as
    // if it had been minted for a different app claiming the same body+path.
    const wrongAppPayload = signedGatewayPayload(timestamp, "recall", GATEWAY_PATH, capturedBody);
    expect(verifySignature(wrongAppPayload, FENNEC_SECRET, signature ?? null)).toBe(false);
  });

  it("cross-app privilege confusion: a request signed with Fennec's secret must not verify as Arctic's", async () => {
    let capturedBody = "";
    let capturedHeaders: Record<string, string> = {};

    const fetchStub = vi.fn(async (_url: string, init: RequestInit) => {
      capturedBody = init.body as string;
      capturedHeaders = init.headers as Record<string, string>;
      return new Response(
        JSON.stringify({
          v: 1,
          text: "ok",
          provider: "admin",
          model: "claude-sonnet-5",
          usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 },
          latencyMs: 10,
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchStub);

    const { llmClient } = await import("./client");
    await llmClient().complete({ system: "sys", user: "hi", maxTokens: 100, tier: "fast" });

    const timestamp = capturedHeaders["x-codefox-timestamp"]!;
    const signature = capturedHeaders["x-codefox-signature"];
    const signedPayload = signedGatewayPayload(timestamp, "fennec", GATEWAY_PATH, capturedBody);

    // Fennec's signature must not verify against Arctic's secret — if it did,
    // codefox-admin's `feedSecretFor(app)` lookup would be the only thing
    // stopping one app's request from being accepted as another's, and a
    // misconfigured or copy-pasted secret on either side would go unnoticed.
    expect(verifySignature(signedPayload, RECALL_SECRET, signature ?? null)).toBe(false);
  });
});

/**
 * The suite's one AI rule (`@codefox/shared/ai/mode.ts`), through Fennec's one
 * factory: Codefox Admin connected means its gateway and nothing else; without
 * it, AI is off without an error. A vendor key left in the environment is
 * never read: it is named at boot so the operator can remove it.
 */
describe("Fennec's AI: Admin's gateway, or off", () => {
  const OWN_KEY = "sk-ant-fennec-unit-not-a-real-key";
  const LEFTOVER = { ANTHROPIC_API_KEY: OWN_KEY, AI_MODEL_FAST: "claude-haiku-4-5", AI_MODEL_BEST: "claude-sonnet-5" };

  /** Every request the client makes, answered as Admin's gateway would answer. */
  function recorder() {
    const seen: { url: string; headers: Headers; body: string }[] = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      seen.push({ url: String(url), headers: new Headers(init.headers as HeadersInit), body: String(init.body) });
      const answer = {
        v: 2,
        text: "ok",
        provider: "admin",
        model: "claude-sonnet-5",
        latencyMs: 5,
        usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 },
      };
      return new Response(JSON.stringify(answer), { status: 200 });
    });
    return { seen, fetchImpl: fetchImpl as unknown as typeof fetch };
  }

  async function load(vars: Record<string, string>) {
    vi.resetModules();
    process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    delete process.env.CODEFOX_AUTH_ORIGIN;
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    clearAiKeys();
    Object.assign(process.env, vars);
    const config = await import("@/config/env");
    const node = await import("./gateway-node");
    return { ...config, ...node };
  }

  /** Everything `env()` said at boot, warnings and info alike. */
  function bootLines() {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    return () => [...warn.mock.calls, ...info.mock.calls].map((c) => String(c[0])).join("\n");
  }

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.CODEFOX_AUTH_ORIGIN;
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    clearAiKeys();
  });

  it("connected: only Admin's gateway is asked, by tier with no model, even with a leftover vendor key, which is named and never logged", async () => {
    const said = bootLines();
    const m = await load({ CODEFOX_AUTH_ORIGIN: "https://admin.acme.test", CODEFOX_AUTH_FEED_SECRET: FENNEC_SECRET, ...LEFTOVER });
    expect(m.aiMode()).toBe("gateway");
    expect(m.features.llm()).toBe(true);

    const { seen, fetchImpl } = recorder();
    const client = m.fennecLlmClient({ fetchImpl });
    expect(client.provider).toBe("admin");
    await client.complete({ system: "s", user: "u", maxTokens: 10, tier: "fast" });
    await client.complete({ system: "s", user: "u", maxTokens: 10, tier: "best" });

    expect(seen.map((s) => s.url)).toEqual([`https://admin.acme.test${GATEWAY_PATH}`, `https://admin.acme.test${GATEWAY_PATH}`]);
    for (const s of seen) {
      expect(s.headers.get("x-api-key")).toBeNull();
      expect(JSON.parse(s.body)).not.toHaveProperty("model");
      expect(s.body).not.toMatch(/claude-|"model"/);
    }

    expect(said()).toContain("ANTHROPIC_API_KEY, AI_MODEL_FAST, AI_MODEL_BEST are no longer read");
    expect(said()).not.toContain(OWN_KEY);
  });

  it("connected through the apex counts too: the feed secret with CODEFOX_APEX is Admin", async () => {
    bootLines();
    const m = await load({ CODEFOX_APEX: "acme.test", CODEFOX_AUTH_FEED_SECRET: FENNEC_SECRET, ...LEFTOVER });
    expect(m.aiMode()).toBe("gateway");
    const { seen, fetchImpl } = recorder();
    await m.fennecLlmClient({ fetchImpl }).complete({ system: "s", user: "u", maxTokens: 10, tier: "best" });
    expect(seen.map((s) => s.url)).toEqual([`https://admin.acme.test${GATEWAY_PATH}`]);
  });

  it("a leftover vendor key never routes around Admin's gateway: not connected, a full own-key set still means AI is off, no vendor is called", async () => {
    const said = bootLines();
    const m = await load({ ...LEFTOVER, AI_API_KEY: "sk-proj-fennec-unit-not-a-real-key" });
    expect(() => m.env()).not.toThrow();
    expect(m.aiMode()).toBe("off");
    expect(m.features.llm()).toBe(false);
    expect(m.features.llmGateway()).toBe(false);

    const { seen, fetchImpl } = recorder();
    const client = m.fennecLlmClient({ fetchImpl });
    expect(client.configured).toBe(false);
    await expect(client.complete({ system: "s", user: "u", maxTokens: 10, tier: "fast" })).rejects.toThrow("no_ai_provider_configured");
    expect(seen).toHaveLength(0);
    expect(said()).toMatch(/AI_API_KEY.*no longer read/);
    expect(said()).not.toContain(OWN_KEY);
  });

  it("neither: AI is off, an unconfigured client, every gate dark, and no error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    const m = await load({});
    expect(() => m.env()).not.toThrow();
    expect(m.aiMode()).toBe("off");
    expect(m.features.llm()).toBe(false);
    expect(m.features.callSignalExtraction()).toBe(false);
    const { seen, fetchImpl } = recorder();
    const client = m.fennecLlmClient({ fetchImpl });
    expect(client.configured).toBe(false);
    expect(m.fennecGatewayClient().configured).toBe(false);
    await expect(client.complete({ system: "s", user: "u", maxTokens: 10, tier: "fast" })).rejects.toThrow("no_ai_provider_configured");
    expect(seen).toHaveLength(0);
    expect(warn).not.toHaveBeenCalled();
  });
});

/**
 * Connected is not ready: a fresh Admin holds no vendor key and
 * every call answers 503, so Fennec draws an AI control on `aiReady(tier)`,
 * the suite's one readiness check, signed as "fennec" with the feed secret.
 */
describe("aiReady: Admin's gateway would serve the tier now", () => {
  const status = (fast: boolean, best: boolean) => ({
    v: 1,
    limit: { allowed: true },
    limits: { enabled: true, dailyCallLimit: 500, dailyCalls: 0, monthlySpendLimitUsd: null, monthlySpendUsd: 0, configured: false },
    tiers: [
      { tier: "fast", model: "m-fast", configured: fast },
      { tier: "best", model: "m-best", configured: best },
    ],
    transcription: [],
  });

  async function load(vars: Record<string, string>) {
    vi.resetModules();
    process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    delete process.env.CODEFOX_AUTH_ORIGIN;
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    clearAiKeys();
    Object.assign(process.env, vars);
    const shared = await import("@codefox/shared/ai/index.ts");
    shared.forgetGatewayStatus();
    return import("./client");
  }

  afterEach(() => {
    delete process.env.CODEFOX_AUTH_ORIGIN;
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
  });

  it("not connected: not ready, and nothing is asked", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const { aiReady } = await load({});
    expect(await aiReady("fast", { fetchImpl })).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("connected: ready only for a tier whose key Admin holds, asked once, signed as fennec", async () => {
    const seen: { url: string; headers: Record<string, string>; body: string }[] = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      seen.push({ url: String(url), headers: init.headers as Record<string, string>, body: String(init.body) });
      return new Response(JSON.stringify(status(true, false)), { status: 200 });
    }) as unknown as typeof fetch;
    const { aiReady } = await load({ CODEFOX_AUTH_ORIGIN: "https://admin.acme.test", CODEFOX_AUTH_FEED_SECRET: FENNEC_SECRET });

    expect(await aiReady("fast", { fetchImpl })).toBe(true);
    expect(await aiReady("best", { fetchImpl })).toBe(false);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("https://admin.acme.test/api/llm/status");
    const { headers, body } = seen[0]!;
    expect(headers["x-codefox-app"]).toBe("fennec");
    const payload = signedGatewayPayload(headers["x-codefox-timestamp"]!, "fennec", "/api/llm/status", body);
    expect(verifySignature(payload, FENNEC_SECRET, headers["x-codefox-signature"] ?? null)).toBe(true);
  });
});
