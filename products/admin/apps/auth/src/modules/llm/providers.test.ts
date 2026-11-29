import { describe, expect, it } from "vitest";
import { KNOWN_MODELS, embeddingModels, isPricedModel, modelsByProvider, priceEmbedding, providerForModel } from "./pricing";
import { PROVIDERS, PROVIDER_IDS, isChatProvider, isClassifierProvider, isEmbedProvider, providerSpec } from "./providers";

/**
 * The registry and the model table have to agree, and nothing else checks
 * that: `pricing.ts` names a provider per model, `providers.ts` says how to
 * reach one, and a model naming a vendor that does not exist is a 503 at call
 * time rather than a compile error — because the model id arrives from a
 * database row.
 */

describe("every model has a reachable vendor", () => {
  it("maps each known model to a provider in the registry", () => {
    for (const model of KNOWN_MODELS) {
      const provider = providerForModel(model);
      expect(provider, `${model} has no provider`).not.toBeNull();
      expect(providerSpec(provider!), `${model} names unknown provider ${provider}`).not.toBeNull();
    }
  });

  it("covers every registered vendor with at least one model", () => {
    // A vendor with no models is a key an operator can set that can never be
    // routed to — visible in the console as configured, and unusable.
    // The embedding vendors' models are EMBEDDING_MODELS, kept out of the chat table on purpose.
    const withModels = new Set([...modelsByProvider().map((group) => group.provider), ...embeddingModels().map((m) => m.provider)]);
    expect([...withModels].sort()).toEqual([...PROVIDER_IDS].sort());
  });

  it("only leaves a model unpriced when its vendor reports the cost itself", () => {
    // `rate: null` is a supported state, but it must never be an accident: an
    // unpriced call meters as null cost, which does NOT count toward the
    // monthly spend ceiling. So a model without a rate is only safe when the
    // vendor tells us what the call cost — which is exactly the aggregator
    // case. Anything else unpriced is an uncapped route.
    for (const model of KNOWN_MODELS.filter((m) => !isPricedModel(m))) {
      const spec = providerSpec(providerForModel(model)!)!;
      expect(spec.reportsCost, `${model} has no rate and its vendor reports no cost`).toBe(true);
    }
  });
});

describe("the registry itself", () => {
  it("gives every vendor a key variable and a default endpoint", () => {
    for (const spec of Object.values(PROVIDERS)) {
      expect(spec.apiKeyEnvVar).toMatch(/^[A-Z0-9_]+$/);
      expect(spec.defaultBaseUrl).toMatch(/^https:\/\//);
      // A trailing slash would double up when an adapter appends its path.
      expect(spec.defaultBaseUrl.endsWith("/")).toBe(false);
    }
  });

  it("keeps a base-URL override for Anthropic only — the other six are constants", () => {
    const overridable = Object.values(PROVIDERS).filter((s) => s.baseUrlEnvVar).map((s) => s.id);
    expect(overridable).toEqual(["anthropic"]);
  });

  it("keeps env var names unique across vendors", () => {
    const names = Object.values(PROVIDERS).flatMap((s) => [s.apiKeyEnvVar, ...(s.baseUrlEnvVar ? [s.baseUrlEnvVar] : [])]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("speaks two chat dialects (Anthropic's, and everyone else's), plus one classifier and the embedding vendors", () => {
    const kinds = new Set(Object.values(PROVIDERS).map((s) => s.kind));
    expect([...kinds].sort()).toEqual(["anthropic", "embed", "openai", "systemone"]);
    expect(PROVIDERS.anthropic.kind).toBe("anthropic");
    // The classifier is TypeSafe alone; nothing else may be mistaken for one.
    expect(Object.values(PROVIDERS).filter((s) => s.kind === "systemone").map((s) => s.id)).toEqual(["typesafe"]);
  });

  it("registers TypeSafe as a System One classifier behind TYPESAFE_API_KEY", () => {
    expect(PROVIDERS.typesafe).toEqual({
      id: "typesafe",
      label: "TypeSafe",
      note: "Jev (System One classifier)",
      kind: "systemone",
      apiKeyEnvVar: "TYPESAFE_API_KEY",
      defaultBaseUrl: "https://api.typesafe.ai/v1",
    });
  });

  it("returns null rather than throwing for a string that names no vendor", () => {
    expect(providerSpec("not-a-vendor")).toBeNull();
    expect(providerSpec("")).toBeNull();
  });
});

/**
 * Chat and classification are two different contracts on two different
 * routes. A chat model handed a classify body (or Jev handed a system prompt)
 * is at best a 4xx and at worst a billed call that answers nothing — so which
 * side a vendor is on is a property of its kind, asked in one place.
 */
describe("chat vs classifier providers never cross", () => {
  it("puts every vendor on exactly one side", () => {
    for (const spec of Object.values(PROVIDERS)) {
      expect([isChatProvider(spec), isClassifierProvider(spec), isEmbedProvider(spec)].filter(Boolean), spec.id).toHaveLength(1);
    }
  });

  it("classes TypeSafe as a classifier and never as chat", () => {
    expect(isClassifierProvider(PROVIDERS.typesafe)).toBe(true);
    expect(isChatProvider(PROVIDERS.typesafe)).toBe(false);
  });

  it("classes every other vendor as chat, but the embedding vendors", () => {
    for (const spec of Object.values(PROVIDERS).filter((s) => s.id !== "typesafe" && s.kind !== "embed")) {
      expect(isChatProvider(spec), spec.id).toBe(true);
    }
  });
});

describe("the embedding vendors", () => {
  it("serve only /api/llm/embed: never a chat or classifier vendor, and every one of their models priced", () => {
    for (const { model, provider } of embeddingModels()) {
      const spec = providerSpec(provider)!;
      expect(spec.kind, model).toBe("embed");
      expect(isChatProvider(spec) || isClassifierProvider(spec), model).toBe(false);
      expect(KNOWN_MODELS, `${model} must never be offered to a chat tier`).not.toContain(model);
      expect(priceEmbedding(model, 1_000_000)!.costMicroUsd, model).toBeGreaterThan(0);
    }
  });

  it("price per input token, rounding half up", () => {
    expect(priceEmbedding("text-embedding-3-small", 1_000_000)).toEqual({ costMicroUsd: 20_000, inputRateMicroUsdPerMtok: 20_000 });
    expect(priceEmbedding("text-embedding-3-small", 25)).toEqual({ costMicroUsd: 1, inputRateMicroUsdPerMtok: 20_000 });
    expect(priceEmbedding("claude-haiku-4-5", 10)).toBeNull();
  });
});
