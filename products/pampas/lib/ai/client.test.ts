import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mutable so each test sets exactly the env it exercises. The real module is
// kept for the gate (`adminConnected`) and Pampas' tiers, so the rule under
// test is the one the app runs.
const fakeEnv = vi.hoisted(() => ({ current: {} as Record<string, string | undefined> }));
vi.mock("@/lib/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/config/env")>()),
  env: () => fakeEnv.current,
}));

import {
  adminUsageUrl,
  aiAvailableForForm,
  effectiveAiEnabled,
  aiConfigured,
  aiNotReadyReason,
  aiReady,
  aiReadyForForm,
  forgetAiReady,
  aiMode,
  aiProviderName,
  aiProviderForDisclosure,
  llmClient,
} from "@/lib/ai/client";

const GATEWAY = { CODEFOX_AUTH_ORIGIN: "https://admin.example.test", CODEFOX_AUTH_FEED_SECRET: "s".repeat(32) };
const LEFTOVER_KEY = { ANTHROPIC_API_KEY: "sk-ant-test-own-key", AI_MODEL_FAST: "claude-haiku-4-5", AI_MODEL_BEST: "claude-sonnet-5" };

/** A gateway answer, as Admin's POST /api/llm/complete sends it. */
function gatewayAnswer(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const answered = (model: string, text = '{"ok":true}') => gatewayAnswer({
  v: 2, text, provider: "some-vendor", model, latencyMs: 7,
  usage: { inputTokens: 3, outputTokens: 2, cacheWriteTokens: 0, cacheReadTokens: 0 },
});

beforeEach(() => {
  fakeEnv.current = {};
  forgetAiReady();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("without Codefox Admin", () => {
  it("reports AI off, without throwing, and builds an unconfigured client", () => {
    expect(aiMode()).toBe("off");
    expect(aiConfigured()).toBe(false);
    expect(aiAvailableForForm({}, false)).toBe(false);
    expect(aiProviderName()).toBeNull();
    const client = llmClient();
    expect(client.configured).toBe(false);
    expect(client.provider).toBe("none");
  });

  it("the retired OpenRouter keys do not turn AI on", () => {
    fakeEnv.current = { OPENROUTER_API_KEY: "sk-or-x", OPENROUTER_MODEL: "some/model" };
    expect(aiConfigured()).toBe(false);
    expect(llmClient().configured).toBe(false);
  });

  it("knows no Admin → Usage link without an Admin origin", () => {
    expect(adminUsageUrl()).toBeNull();
  });
});

describe("through Codefox Admin's gateway", () => {
  beforeEach(() => {
    fakeEnv.current = { ...GATEWAY };
  });

  it("is configured, honours the form's own switch, and names the gateway in the disclosure", () => {
    expect(aiMode()).toBe("gateway");
    expect(aiConfigured()).toBe(true);
    expect(aiAvailableForForm({}, false)).toBe(true);
    expect(aiAvailableForForm({ aiEnabled: false }, false)).toBe(false);
    // Password-protected: off unless the owner chose; an explicit choice, either way, stands.
    expect(aiAvailableForForm({}, true)).toBe(false);
    expect(aiAvailableForForm({ aiEnabled: true }, true)).toBe(true);
    expect(aiAvailableForForm({ aiEnabled: false }, true)).toBe(false);
    expect(effectiveAiEnabled({}, true)).toBe(false);
    expect(effectiveAiEnabled({}, false)).toBe(true);
    expect(effectiveAiEnabled({ aiEnabled: true }, true)).toBe(true);
    expect(aiProviderName()).toBe("Foxden Admin's AI gateway");
    expect(llmClient()).toMatchObject({ configured: true, provider: "admin" });
  });

  it("asks for a tier and never sends a model", async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => answered("whatever-admin-routes"));
    vi.stubGlobal("fetch", fetchMock);

    await llmClient().completeDetailed({
      system: "s",
      user: "u",
      tier: "best",
      maxTokens: 64,
      schema: { name: "thing", schema: { type: "object" } },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://admin.example.test/api/llm/complete");
    expect((init?.headers as Record<string, string>)["x-codefox-app"]).toBe("pampas");
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body.tier).toBe("best");
    expect(body).not.toHaveProperty("model");
    expect(JSON.stringify(body)).not.toMatch(/claude-|gpt-|"model"/);
  });

  it("with a leftover vendor key and models set too, still only the gateway: the key never sent, and no fallback when Admin refuses", async () => {
    fakeEnv.current = { ...GATEWAY, ...LEFTOVER_KEY };
    expect(aiMode()).toBe("gateway");
    expect(aiProviderName()).toBe("Foxden Admin's AI gateway");
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      gatewayAnswer({ error: "daily_call_limit_exceeded" }, 429));
    vi.stubGlobal("fetch", fetchMock);

    await expect(llmClient().complete({ system: "s", user: "u", tier: "fast", maxTokens: 64 })).rejects.toThrow(/^admin_429/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://admin.example.test/api/llm/complete");
    expect((init?.headers as Record<string, string>)["x-api-key"]).toBeUndefined();
    expect(String(init?.body)).not.toContain("claude-");
  });

  it("works whatever model Admin's routing answered with, and reports which one it was", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answered("a-model-pampas-never-heard-of", '{"ok":true}')));

    const detail = await llmClient().completeDetailed({
      system: "s",
      user: "u",
      tier: "best",
      maxTokens: 64,
      schema: { name: "thing", schema: { type: "object" } },
    });

    expect(JSON.parse(detail.text)).toEqual({ ok: true });
    expect(detail.model).toBe("a-model-pampas-never-heard-of");
  });

  it("links Admin → Usage from the suite origin, never a literal host", () => {
    expect(adminUsageUrl()).toBe("https://admin.example.test/usage");
    fakeEnv.current = { ...GATEWAY, CODEFOX_AUTH_ORIGIN: "https://console.acme.io/" };
    expect(adminUsageUrl()).toBe("https://console.acme.io/usage");
  });
});

describe("a leftover vendor key never routes around Admin's gateway", () => {
  it("not connected, a key and models left in .env turn nothing on and reach no vendor", async () => {
    fakeEnv.current = { ...LEFTOVER_KEY, AI_API_KEY: "sk-proj-leftover", AI_PROVIDER: "openai" };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    expect(aiMode()).toBe("off");
    expect(aiConfigured()).toBe(false);
    expect(aiProviderName()).toBeNull();
    const client = llmClient();
    expect(client).toMatchObject({ configured: false, provider: "none" });
    await expect(client.complete({ system: "s", user: "u", tier: "fast", maxTokens: 64 })).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/** A test double where the probe takes `typeof fetch`. */
const asFetch = (f: unknown) => f as typeof fetch;

describe("whether the gateway would serve a call now (POST /api/llm/status)", () => {
  /** Admin's status answer: a key for every tier unless told otherwise. */
  const status = (over: { fast?: boolean; best?: boolean; allowed?: boolean } = {}) => gatewayAnswer({
    v: 1,
    limit: over.allowed === false ? { allowed: false, code: "app_disabled" } : { allowed: true },
    limits: { enabled: over.allowed !== false, dailyCallLimit: 100, dailyCalls: 0, monthlySpendLimitUsd: null, monthlySpendUsd: 0, configured: false },
    tiers: [
      { tier: "fast", model: "m-fast", configured: over.fast ?? true },
      { tier: "best", model: "m-best", configured: over.best ?? true },
      { tier: "realtime", model: "m-rt", configured: false },
    ],
    transcription: [],
  });

  beforeEach(() => {
    fakeEnv.current = { ...GATEWAY };
  });

  it("is off without Admin, and asks nothing", async () => {
    fakeEnv.current = {};
    const fetchImpl = vi.fn();
    expect(await aiReady("fast", { fetchImpl: asFetch(fetchImpl) })).toBe(false);
    expect(await aiReadyForForm({}, false, { fetchImpl: asFetch(fetchImpl) })).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("a fresh install: connected, but Admin holds no key for the tier, so not ready", async () => {
    const fetchImpl = vi.fn(async () => status({ fast: false, best: false }));
    expect(aiConfigured()).toBe(true);
    expect(await aiReady("fast", { fetchImpl: asFetch(fetchImpl) })).toBe(false);
    expect(await aiReady("best", { fetchImpl: asFetch(fetchImpl) })).toBe(false);
    expect(await aiReadyForForm({}, false, { fetchImpl: asFetch(fetchImpl) })).toBe(false);
  });

  it("the disclosure leaves the gateway out only while AI is not set up, never for a passing refusal", async () => {
    expect(await aiProviderForDisclosure({ fetchImpl: asFetch(vi.fn(async () => status({ best: false }))) })).toBeNull();
    forgetAiReady();
    expect(await aiProviderForDisclosure({ fetchImpl: asFetch(vi.fn(async () => status({ allowed: false }))) })).toBeNull();
    forgetAiReady();
    expect(await aiProviderForDisclosure({ fetchImpl: asFetch(vi.fn(async () => status())) })).toBe("Foxden Admin's AI gateway");
    forgetAiReady();
    const down = vi.fn(async (): Promise<Response> => { throw new Error("connect ECONNREFUSED"); });
    expect(await aiProviderForDisclosure({ fetchImpl: asFetch(down) })).toBe("Foxden Admin's AI gateway");
  });

  it("ready when Admin routes the tier to a model it holds the key for, signed as Pampas", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => status());
    expect(await aiReady("fast", { fetchImpl: asFetch(fetchImpl) })).toBe(true);
    expect(await aiReadyForForm({}, false, { fetchImpl: asFetch(fetchImpl) })).toBe(true);
    expect(await aiReadyForForm({ aiEnabled: false }, false, { fetchImpl: asFetch(fetchImpl) })).toBe(false);
    expect(await aiReadyForForm({}, true, { fetchImpl: asFetch(fetchImpl) })).toBe(false);
    expect(await aiReadyForForm({ aiEnabled: true }, true, { fetchImpl: asFetch(fetchImpl) })).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://admin.example.test/api/llm/status");
    const headers = init?.headers as Record<string, string>;
    expect(headers["x-codefox-app"]).toBe("pampas");
    expect(headers["x-codefox-signature"]).toBeTruthy();
    expect(JSON.parse(String(init?.body))).toEqual({ v: 1 });
  });

  it("answers per tier", async () => {
    const fetchImpl = vi.fn(async () => status({ fast: true, best: false }));
    expect(await aiReady("fast", { fetchImpl: asFetch(fetchImpl) })).toBe(true);
    expect(await aiReady("best", { fetchImpl: asFetch(fetchImpl) })).toBe(false);
  });

  it("not ready when Admin has switched Pampas off or a limit is reached", async () => {
    const fetchImpl = vi.fn(async () => status({ allowed: false }));
    expect(await aiReady("fast", { fetchImpl: asFetch(fetchImpl) })).toBe(false);
  });

  it("not ready when Admin cannot be reached or refuses the signature", async () => {
    expect(await aiReady("fast", { fetchImpl: asFetch(vi.fn(async () => { throw new Error("ECONNREFUSED"); })) })).toBe(false);
    forgetAiReady();
    expect(await aiReady("fast", { fetchImpl: asFetch(vi.fn(async () => gatewayAnswer({ error: "bad_signature" }, 401))) })).toBe(false);
  });

  it("an Admin from before /status cannot say, so connected is enough", async () => {
    expect(await aiReady("fast", { fetchImpl: asFetch(vi.fn(async () => gatewayAnswer({ error: "not_found" }, 404))) })).toBe(true);
  });

  it("says why, in the words the AI services and MCP tools already use", async () => {
    const reason = async (answer: () => Response | Promise<Response>) => {
      forgetAiReady();
      return aiNotReadyReason("best", { fetchImpl: asFetch(vi.fn(async () => answer())) });
    };
    expect(await reason(() => status())).toBeNull();
    expect(await reason(() => status({ best: false }))).toBe("admin_no_model");
    expect(await reason(() => status({ allowed: false }))).toBe("admin_ai_off");
    expect(await reason(() => gatewayAnswer({ error: "bad_signature" }, 401))).toBe("admin_refused");
    fakeEnv.current = {};
    expect(await reason(() => status())).toBe("not_configured");
  });

  it("caches the answer, and forgets it on request", async () => {
    const fetchImpl = vi.fn(async () => status());
    await aiReady("fast", { fetchImpl: asFetch(fetchImpl) });
    await aiReady("best", { fetchImpl: asFetch(fetchImpl) });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    forgetAiReady();
    await aiReady("fast", { fetchImpl: asFetch(fetchImpl) });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
