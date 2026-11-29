import { describe, expect, it } from "vitest";
import {
  AI_KEY_PREFIXES,
  AI_PROVIDER_IDS,
  AI_PROVIDERS,
  aiProviderOffers,
  detectAiProvider,
  detectionWords,
} from "../src/ai/providers.ts";

/**
 * "The operator pastes a key and the system works out the provider by itself" (product owner). The key's
 * shape is the only evidence besides what the operator wrote: no network call is ever made to find out. Every key
 * below is a made-up string of the right shape, never a real one.
 */

const tail = "-not-a-real-key-0123456789";

describe("detectAiProvider: one test per prefix", () => {
  it.each([
    ["sk-ant-api03" + tail, "anthropic"],
    ["sk-or-v1" + tail, "openrouter"],
    ["sk-proj-" + tail, "openai"],
    ["sk-" + tail, "openai"],
  ] as const)("%s is %s, from the key's prefix", (key, provider) => {
    expect(detectAiProvider({ key })).toEqual({ ok: true, provider, via: "key prefix" });
  });

  it("a vendor's own prefix wins over OpenAI's bare sk- it starts with", () => {
    expect(detectAiProvider({ key: "sk-ant-x" }).ok && detectAiProvider({ key: "sk-ant-x" })).toMatchObject({ provider: "anthropic" });
    expect(detectAiProvider({ key: "sk-or-x" })).toMatchObject({ provider: "openrouter" });
    expect(detectAiProvider({ key: "sk-proj-x" })).toMatchObject({ provider: "openai" });
    // The table itself is ordered so that no later prefix is a longer form of an earlier one.
    AI_KEY_PREFIXES.forEach((later, i) => {
      for (const earlier of AI_KEY_PREFIXES.slice(0, i)) expect(later.prefix.startsWith(earlier.prefix), `${later.prefix} after ${earlier.prefix}`).toBe(false);
    });
  });

  it("a prefix alone, with nothing after it, is not a key", () => {
    expect(detectAiProvider({ key: "sk-ant-" })).toMatchObject({ provider: "openai" });
    expect(detectAiProvider({ key: "gsk_" })).toEqual({ ok: false, reason: "unrecognised_key" });
  });

  it("an unrecognised key refuses with no AI_BASE_URL, and is an OpenAI-compatible server's with one", () => {
    expect(detectAiProvider({ key: "3f9c" + tail })).toEqual({ ok: false, reason: "unrecognised_key" });
    expect(detectAiProvider({ key: "3f9c" + tail, baseUrl: "https://api.mistral.ai/v1" })).toEqual({ ok: true, provider: "openai-compatible", via: "AI_BASE_URL" });
  });

  it("with AI_BASE_URL, a shared prefix (sk-, which DeepSeek and most proxies issue too) is an OpenAI-compatible server's", () => {
    expect(detectAiProvider({ key: "sk-" + tail, baseUrl: "https://api.deepseek.com/v1" })).toMatchObject({ provider: "openai-compatible" });
  });

  it("with AI_BASE_URL, a vendor's own prefix stays that vendor's: the URL is a proxy in front of it", () => {
    expect(detectAiProvider({ key: "sk-ant-x", baseUrl: "https://proxy.example" })).toMatchObject({ provider: "anthropic", via: "key prefix" });
    expect(detectAiProvider({ key: "sk-proj-x", baseUrl: "https://proxy.example/v1" })).toMatchObject({ provider: "openai" });
  });

  it("AI_PROVIDER overrides the key's shape, and an unknown name refuses", () => {
    expect(detectAiProvider({ key: "sk-x", explicit: "google" })).toEqual({ ok: true, provider: "google", via: "AI_PROVIDER" });
    expect(detectAiProvider({ key: "sk-x", explicit: "nope" })).toEqual({ ok: false, reason: "unknown_provider" });
  });

  it("never says the key: the detection carries a provider and a source only", () => {
    const key = "sk-proj-" + tail;
    expect(JSON.stringify(detectAiProvider({ key }))).not.toContain(tail);
    expect(detectionWords("openai", "key prefix")).toBe("OpenAI, from the key's prefix");
    expect(detectionWords("openai-compatible", "AI_BASE_URL")).toBe("OpenAI-compatible, at AI_BASE_URL");
  });
});

describe("what one key serves", () => {
  it("is one matrix: OpenAI and Groq keys also transcribe and speak, OpenAI and a compatible server embed, three providers only embed", () => {
    const offers = Object.fromEntries(AI_PROVIDER_IDS.map((id) => [id, AI_PROVIDERS[id].services]));
    expect(offers).toEqual({
      anthropic: ["chat"],
      openai: ["chat", "transcribe", "speak", "embed"],
      google: ["chat"],
      openrouter: ["chat"],
      groq: ["chat", "transcribe", "speak"],
      xai: ["chat"],
      "openai-compatible": ["chat", "embed"],
      voyage: ["embed"],
      cohere: ["embed"],
      mistral: ["embed"],
    });
    expect(aiProviderOffers("anthropic", "transcribe")).toBe(false);
    expect(aiProviderOffers("groq", "speak")).toBe(true);
    expect(aiProviderOffers("anthropic", "embed")).toBe(false);
    expect(aiProviderOffers("voyage", "chat")).toBe(false);
  });

  it("every provider but openai-compatible has a root of its own", () => {
    expect(AI_PROVIDER_IDS.filter((id) => AI_PROVIDERS[id].defaultBaseUrl === null)).toEqual(["openai-compatible"]);
  });
});
