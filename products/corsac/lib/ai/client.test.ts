import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetGatewayStatus } from "@codefox/shared/ai";

const fakeEnv = vi.hoisted(() => ({
  CODEFOX_AUTH_ORIGIN: undefined as string | undefined,
  CODEFOX_AUTH_FEED_SECRET: undefined as string | undefined,
  ANTHROPIC_API_KEY: undefined as string | undefined,
  AI_MODEL_FAST: undefined as string | undefined,
}));
// The real module's gate and tiers, so the rule under test is the one the app runs.
vi.mock("@/lib/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/config/env")>()),
  env: () => fakeEnv,
}));

import { aiMode, aiReady, gatewayErrorCode, llmClient } from "@/lib/ai/client";
import { envWarnings, parseEnv, type Env } from "@/lib/config/env";

afterEach(() => {
  Object.assign(fakeEnv, { CODEFOX_AUTH_ORIGIN: undefined, CODEFOX_AUTH_FEED_SECRET: undefined, ANTHROPIC_API_KEY: undefined, AI_MODEL_FAST: undefined });
  vi.unstubAllGlobals();
});

const LEFTOVER_KEY = { ANTHROPIC_API_KEY: "sk-ant-test-own-key", AI_MODEL_FAST: "claude-haiku-4-5" };
const request = { system: "s", user: "u", tier: "fast" as const, maxTokens: 32 };

describe("the one AI rule: Admin's gateway, or off", () => {
  it("not connected: off, without an error", () => {
    expect(aiMode()).toBe("off");
    expect(llmClient().configured).toBe(false);
  });

  it("a leftover vendor key never routes around Admin's gateway: not connected, it turns nothing on", () => {
    Object.assign(fakeEnv, LEFTOVER_KEY);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    expect(aiMode()).toBe("off");
    expect(llmClient().configured).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("connected to Admin with a leftover key set too: the gateway only, the key never sent", async () => {
    Object.assign(fakeEnv, { CODEFOX_AUTH_ORIGIN: "https://admin.example.com", CODEFOX_AUTH_FEED_SECRET: "shh", ...LEFTOVER_KEY });
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify({ error: "app_disabled" }), { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);

    expect(aiMode()).toBe("gateway");
    await expect(llmClient().complete(request)).rejects.toThrow(/^admin_403/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://admin.example.com/api/llm/complete");
    expect((init?.headers as Record<string, string>)["x-api-key"]).toBeUndefined();
    expect(String(init?.body)).not.toMatch(/claude-|"model"|sk-ant/);
  });
});

describe("the env schema", () => {
  const base = { DATABASE_URL: "postgres://u:p@localhost:5432/db", APP_SECRET: "0123456789abcdef0123456789abcdef", BASE_URL: "https://sign.example.com", ORG_NAME: "Codefox", EMAIL_BACKEND: "none", ALLOWED_EMAIL_DOMAINS: "example.com" };
  const connected = { CODEFOX_AUTH_ORIGIN: "https://admin.example.com", CODEFOX_AUTH_FEED_SECRET: "f".repeat(32) };

  it("a retired AI key boots, connected or not, and is never parsed into the environment", () => {
    for (const extra of [{}, connected]) {
      const parsed = parseEnv({ ...base, ...extra, ANTHROPIC_API_KEY: "sk-ant-x" }) as Env & Record<string, unknown>;
      expect(parsed.ANTHROPIC_API_KEY).toBeUndefined();
    }
  });

  it("the warning names a leftover key, connected or not, and never its value", () => {
    const expected = ["AI goes only through Codefox Admin's gateway: ANTHROPIC_API_KEY is no longer read. Remove it from .env"];
    expect(envWarnings({ ...base, ANTHROPIC_API_KEY: "sk-ant-x" })).toEqual(expected);
    expect(envWarnings({ ...base, ...connected, ANTHROPIC_API_KEY: "sk-ant-x" })).toEqual(expected);
    expect(envWarnings({ ...base, ANTHROPIC_API_KEY: "" })).toEqual([]);
    expect(envWarnings(base)).toEqual([]);
  });
});

it("is unconfigured when neither the origin nor the secret is set", () => {
  fakeEnv.CODEFOX_AUTH_ORIGIN = undefined;
  fakeEnv.CODEFOX_AUTH_FEED_SECRET = undefined;
  expect(llmClient().configured).toBe(false);
});

it("is unconfigured with only the origin set — signing with no secret would be worthless", () => {
  fakeEnv.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";
  fakeEnv.CODEFOX_AUTH_FEED_SECRET = undefined;
  expect(llmClient().configured).toBe(false);
});

it("is unconfigured with only the secret set", () => {
  fakeEnv.CODEFOX_AUTH_ORIGIN = undefined;
  fakeEnv.CODEFOX_AUTH_FEED_SECRET = "shh";
  expect(llmClient().configured).toBe(false);
});

it("is configured against the manager gateway once both are set", () => {
  fakeEnv.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";
  fakeEnv.CODEFOX_AUTH_FEED_SECRET = "shh";
  expect(llmClient().configured).toBe(true);
});

describe("aiReady: whether Admin's gateway would serve the call now", () => {
  const status = (fast: boolean) => new Response(JSON.stringify({
    v: 1,
    limit: { allowed: true },
    limits: { enabled: true, dailyCallLimit: 100, dailyCalls: 0, monthlySpendLimitUsd: null, monthlySpendUsd: 0, configured: false },
    tiers: [{ tier: "fast", model: "m-fast", configured: fast }],
    transcription: [],
  }), { status: 200, headers: { "content-type": "application/json" } });

  beforeEach(() => forgetGatewayStatus());

  it("is off without Admin, and asks nothing", async () => {
    const fetchImpl = vi.fn();
    expect(await aiReady("fast", { fetchImpl: fetchImpl as unknown as typeof fetch })).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("a fresh install: connected, but Admin holds no key for the tier", async () => {
    Object.assign(fakeEnv, { CODEFOX_AUTH_ORIGIN: "https://admin.example.com", CODEFOX_AUTH_FEED_SECRET: "shh" });
    const fetchImpl = vi.fn(async () => status(false));
    expect(await aiReady("fast", { fetchImpl: fetchImpl as unknown as typeof fetch })).toBe(false);
  });

  it("ready when Admin holds the tier's key, asked signed as Corsac", async () => {
    Object.assign(fakeEnv, { CODEFOX_AUTH_ORIGIN: "https://admin.example.com", CODEFOX_AUTH_FEED_SECRET: "shh" });
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => status(true));
    expect(await aiReady("fast", { fetchImpl: fetchImpl as unknown as typeof fetch })).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://admin.example.com/api/llm/status");
    expect((init?.headers as Record<string, string>)["x-codefox-app"]).toBe("corsac");
  });
});

describe("gatewayErrorCode", () => {
  it("passes the shared backend's code-shaped messages through", () => {
    expect(gatewayErrorCode(new Error("admin_401:bad_signature"))).toBe("admin_401:bad_signature");
    expect(gatewayErrorCode(new Error("admin_empty_response"))).toBe("admin_empty_response");
  });

  it("never lets a message that quotes a body reach the log", () => {
    // What JSON.parse says about a 200 that was not JSON, and what a database
    // driver says about a statement: both carry text the gateway or the data
    // put there. The class name is all that survives.
    const parse = new SyntaxError(`Unexpected token '<', "<html>Dear Marcus Ellery" is not valid JSON`);
    expect(gatewayErrorCode(parse)).toBe("SyntaxError");
    expect(gatewayErrorCode(new Error("Failed query: select * from documents"))).toBe("Error");
  });

  it("bounds a code-shaped message and falls back to unknown without a usable name", () => {
    const long = new Error("a".repeat(65));
    long.name = "not a code";
    expect(gatewayErrorCode(long)).toBe("unknown");
    expect(gatewayErrorCode("admin_401:bad_signature")).toBe("unknown");
  });
});
