import { afterEach, describe, expect, it, vi } from "vitest";
import { aiSetup, aiStateLines, aiWarnings } from "@/lib/ai/config";
import { aiAvailable, aiBlock, aiClient, forgetAiBlock } from "@/lib/ai/client";

// Every vendor key and model line Culpeo (or the suite) ever read for its own AI: all retired, none read.
const LEFTOVER = { ANTHROPIC_API_KEY: "fixture-key", AI_MODEL_FAST: "claude-fixture-fast", AI_MODEL_BEST: "claude-fixture-best" };
const GATEWAY = { CODEFOX_AUTH_ORIGIN: "https://admin.fixture.test", CODEFOX_AUTH_FEED_SECRET: "f".repeat(40) };
const gatewayAnswer = (extra: Record<string, unknown> = {}) => new Response(JSON.stringify({
  v: 2, text: "ok", provider: "admin", model: "claude-haiku-4-5",
  usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 }, latencyMs: 10, ...extra,
}), { status: 200 });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("where Culpeo's AI runs", () => {
  it("is off without Codefox Admin, and completes no request", async () => {
    expect(aiSetup({})).toEqual({ source: "off" });
    const client = aiClient({});
    expect(client).toMatchObject({ provider: "none", configured: false });
    await expect(client.completeDetailed({ tier: "fast", system: "", user: "", maxTokens: 1 })).rejects.toThrow("no_ai_provider_configured");
    expect(aiAvailable({})).toBe(false);
  });

  it("a leftover vendor key never turns AI on without Admin, and is never called (attack: routing around Admin's gateway)", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const leftovers = [
      LEFTOVER,
      { AI_PROVIDER: "openai", AI_API_KEY: "fixture-openai-key", AI_MODEL_FAST: "gpt-fast", AI_MODEL_BEST: "gpt-best", AI_BASE_URL: "https://vendor.fixture.test/v1" },
      { COMMUNICATIONS_AI_PROVIDER: "anthropic", COMMUNICATIONS_AI_API_KEY: "sk-ant-legacy-fixture", COMMUNICATIONS_AI_MODEL_FAST: "claude-opus-5", COMMUNICATIONS_AI_MODEL_BEST: "claude-opus-5" },
    ];
    for (const env of leftovers) {
      expect(aiSetup(env)).toEqual({ source: "off" });
      expect(aiAvailable(env)).toBe(false);
      await expect(aiClient(env).completeDetailed({ tier: "fast", system: "s", user: "u", maxTokens: 10 })).rejects.toThrow("no_ai_provider_configured");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("names each leftover AI line so the operator can remove it, never its value", () => {
    const legacy = { ...LEFTOVER, COMMUNICATIONS_AI_API_KEY: "sk-ant-legacy-fixture", AI_API_KEY: "fixture-openai-key" };
    const warnings = aiWarnings(legacy);
    expect(warnings).toEqual(expect.arrayContaining([
      "ANTHROPIC_API_KEY is retired (dead) — remove the line from .env",
      "AI_MODEL_FAST is retired (dead) — remove the line from .env",
      "AI_API_KEY is retired (dead) — remove the line from .env",
      "COMMUNICATIONS_AI_API_KEY is retired (dead) — remove the line from .env",
    ]));
    for (const warning of warnings) for (const value of Object.values(legacy)) expect(warning).not.toContain(value);
    expect(aiWarnings(GATEWAY)).toEqual([]);
  });

  it("keeps an Admin-connected install with blank retired lines on the gateway, naming only the line that has a value", () => {
    const production = { ...GATEWAY, COMMUNICATIONS_AI_PROVIDER: "none", COMMUNICATIONS_AI_API_KEY: "", COMMUNICATIONS_AI_MODEL_FAST: "", COMMUNICATIONS_AI_MODEL_BEST: "", COMMUNICATIONS_AI_BASE_URL: "" };
    expect(aiSetup(production)).toMatchObject({ source: "admin" });
    expect(aiWarnings(production)).toEqual(["COMMUNICATIONS_AI_PROVIDER is retired (dead) — remove the line from .env"]);
  });

  it("goes through Codefox Admin when connected, whatever vendor key is left beside it", () => {
    expect(aiSetup({ ...LEFTOVER, ...GATEWAY })).toEqual({ source: "admin", origin: GATEWAY.CODEFOX_AUTH_ORIGIN, secret: GATEWAY.CODEFOX_AUTH_FEED_SECRET });
    expect(aiClient({ ...LEFTOVER, ...GATEWAY }).provider).toBe("admin");
  });

  it("does not treat half of the Admin pair as connected, even with a vendor key beside it", () => {
    expect(aiAvailable({ CODEFOX_AUTH_ORIGIN: GATEWAY.CODEFOX_AUTH_ORIGIN })).toBe(false);
    expect(aiAvailable({ CODEFOX_AUTH_FEED_SECRET: GATEWAY.CODEFOX_AUTH_FEED_SECRET })).toBe(false);
    expect(aiClient({ ...LEFTOVER, CODEFOX_AUTH_ORIGIN: GATEWAY.CODEFOX_AUTH_ORIGIN }).provider).toBe("none");
  });
});

describe("through Codefox Admin", () => {
  it("asks for a tier and sends no model, signed as communications", async () => {
    const fetchMock = vi.fn(async () => gatewayAnswer({ evaluated: true }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await aiClient({ ...LEFTOVER, ...GATEWAY }).completeDetailed({ tier: "fast", system: "s", user: "u", maxTokens: 10 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://admin.fixture.test/api/llm/complete");
    expect((options.headers as Record<string, string>)["x-codefox-app"]).toBe("communications");
    const body = JSON.parse(options.body as string);
    expect(body.tier).toBe("fast");
    expect(body).not.toHaveProperty("model");
    expect(options.body as string).not.toContain("claude-fixture");
    expect(result).toMatchObject({ text: "ok", model: "claude-haiku-4-5", evaluated: true });
  });

  it("never falls back to a leftover vendor key when Admin refuses or fails (attack: a refusal routed around)", async () => {
    for (const response of [
      () => new Response(JSON.stringify({ error: "app_disabled" }), { status: 403 }),
      () => new Response(JSON.stringify({ error: "daily_call_limit_exceeded" }), { status: 429 }),
      () => new Response("", { status: 502 }),
    ]) {
      const fetchMock = vi.fn(async () => response());
      vi.stubGlobal("fetch", fetchMock);
      await expect(aiClient({ ...LEFTOVER, ...GATEWAY }).completeDetailed({ tier: "fast", system: "s", user: "u", maxTokens: 10 })).rejects.toThrow(/^admin_/);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String((fetchMock.mock.calls[0] as unknown as [string])[0])).toBe("https://admin.fixture.test/api/llm/complete");
    }
  });
});

describe("the AI state the worker says at start (describeAiState)", () => {
  it("says the gateway or off, and names a leftover key without its value", () => {
    expect(aiStateLines(GATEWAY)).toEqual(["Chat: through Codefox Admin's gateway, which chooses the model"]);
    expect(aiStateLines({})[0]).toMatch(/^Chat: off\. AI runs through Codefox Admin/);
    const [line] = aiStateLines({ ...LEFTOVER, ...GATEWAY });
    expect(line).toMatch(/^Chat: through Codefox Admin's gateway.*ANTHROPIC_API_KEY, AI_MODEL_FAST, AI_MODEL_BEST are no longer read/);
    expect(aiStateLines(LEFTOVER)[0]).toMatch(/^Chat: off\./);
    for (const text of [...aiStateLines(LEFTOVER), ...aiStateLines({ ...LEFTOVER, ...GATEWAY })]) expect(text).not.toContain(LEFTOVER.ANTHROPIC_API_KEY);
  });
});

describe("what stops assistance now (Admin's /api/llm/status)", () => {
  afterEach(() => forgetAiBlock());
  const status = (over: Record<string, unknown> = {}) => new Response(JSON.stringify({
    v: 1, limit: { allowed: true }, limits: {}, transcription: [],
    tiers: [{ tier: "fast", model: "claude-haiku-4-5", configured: true }, { tier: "best", model: "claude-opus-5", configured: true }], ...over,
  }), { status: 200 });

  it("is not connected without asking anyone", async () => {
    const fetchMock = vi.fn();
    expect(await aiBlock({}, fetchMock)).toBe("ai_unavailable");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks Admin, signed as Culpeo, and reads its answer", async () => {
    const fetchMock = vi.fn(async () => status());
    expect(await aiBlock(GATEWAY, fetchMock)).toBeNull();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://admin.fixture.test/api/llm/status");
    expect(init.body).toBe('{"v":1}');
    expect(init.headers).toMatchObject({ "x-codefox-app": "communications", "x-codefox-signature": expect.any(String) });
    // Cached: the inbox polls its policy, and Admin is asked once in 30 s.
    expect(await aiBlock(GATEWAY, fetchMock)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("is admin_no_model when the reply tier has no model Admin holds a key for (the 16 Nov report's fresh install)", async () => {
    expect(await aiBlock(GATEWAY, async () => status({ tiers: [{ tier: "fast", model: "claude-haiku-4-5", configured: false }] }))).toBe("admin_no_model");
    forgetAiBlock();
    expect(await aiBlock(GATEWAY, async () => status({ tiers: [] }))).toBe("admin_no_model");
  });

  it("is admin_ai_off when Admin switched Culpeo off, but a reached limit is not a block", async () => {
    expect(await aiBlock(GATEWAY, async () => status({ limit: { allowed: false, code: "app_disabled" } }))).toBe("admin_ai_off");
    forgetAiBlock();
    expect(await aiBlock(GATEWAY, async () => status({ limit: { allowed: false, code: "daily_call_limit_exceeded" } }))).toBeNull();
  });

  it("is admin_refused when Admin refuses the signature, and unknown (null) when Admin cannot say", async () => {
    expect(await aiBlock(GATEWAY, async () => new Response("{}", { status: 401 }))).toBe("admin_refused");
    for (const answer of [async () => new Response("", { status: 404 }), async () => new Response("not json", { status: 200 }), async () => { throw new TypeError("fetch failed"); }]) {
      forgetAiBlock();
      expect(await aiBlock(GATEWAY, answer as typeof fetch)).toBeNull();
    }
  });
});
