import { describe, expect, it } from "vitest";
import { AI_KEY_PREFIXES, aiProviderOffers } from "@codefox/shared/ai/providers.ts";
import { PASTEABLE_PROVIDERS, keyServices, placeProviderKey, placementWords } from "./keys";

/**
 * Placing a pasted key. Every key here is a made-up string of the right shape;
 * none was ever issued by a vendor.
 */
const fake = (prefix: string) => `${prefix}${"x".repeat(32)}`;

describe("placeProviderKey", () => {
  it.each([
    ["sk-ant-", "anthropic"],
    ["sk-or-", "openrouter"],
    ["AIza", "google"],
    ["gsk_", "groq"],
    ["xai-", "xai"],
  ] as const)("places a %s key as %s from its prefix", (prefix, provider) => {
    expect(placeProviderKey(fake(prefix))).toEqual({ ok: true, provider, via: "key_prefix" });
  });

  it("lets the owner's choice win over the shape, as AI_PROVIDER does", () => {
    // DeepSeek and Moonshot issue bare sk- keys, which the shared table calls OpenAI's.
    expect(placeProviderKey(fake("sk-"), "deepseek")).toEqual({ ok: true, provider: "deepseek", via: "chosen" });
  });

  it("places a bare OpenAI key as OpenAI, for embeddings: it serves search by meaning, never a chat tier", () => {
    expect(placeProviderKey(fake("sk-proj-"))).toEqual({ ok: true, provider: "openai", via: "key_prefix" });
    expect(keyServices("openai")).toEqual(["embed"]);
    expect(keyServices("voyage")).toEqual(["embed"]);
  });

  it("refuses a shape nobody can place, without guessing", () => {
    const placed = placeProviderKey(fake("zz-"));
    expect(placed).toEqual({ ok: false, message: expect.stringContaining("Choose the vendor") });
  });

  it("refuses a vendor whose key stays env only (TypeSafe's classifier), and takes the embedding vendors by name", () => {
    expect(placeProviderKey(fake("sk-"), "typesafe").ok).toBe(false);
    expect(placeProviderKey(fake("sk-"), "openai")).toEqual({ ok: true, provider: "openai", via: "chosen" });
    expect(placeProviderKey(fake("pa-"), "voyage")).toEqual({ ok: true, provider: "voyage", via: "chosen" });
  });

  it("refuses pasted text that is not one key (two lines, spaces)", () => {
    expect(placeProviderKey(`${fake("sk-ant-")}\n${fake("gsk_")}`).ok).toBe(false);
    expect(placeProviderKey("   ").ok).toBe(false);
  });

  // Attack: a refusal shown on the page or written to a log must not carry the secret.
  it("never echoes the key in a refusal", () => {
    const secret = fake("zz-");
    for (const chosen of [null, "typesafe"]) {
      const placed = placeProviderKey(secret, chosen);
      expect(placed.ok).toBe(false);
      if (!placed.ok) expect(placed.message).not.toContain(secret.slice(3));
    }
  });

  it("can place every shared prefix that maps to a vendor Admin calls", () => {
    for (const { prefix, provider, shared } of AI_KEY_PREFIXES) {
      // Embeddings-only vendors (Voyage) are env keys here, like TypeSafe's: only chat vendors are pasted.
      if (shared || provider === "openai" || !aiProviderOffers(provider, "chat")) continue;
      expect(placeProviderKey(fake(prefix)).ok, prefix).toBe(true);
    }
  });
});

describe("what the Keys card says", () => {
  it("names the vendor and how it was placed, never the key", () => {
    expect(placementWords("anthropic", "key_prefix")).toBe("Anthropic, from the key's prefix");
    expect(placementWords("deepseek", "chosen")).toBe("DeepSeek, chosen when it was pasted");
    expect(placementWords("groq", "env")).toBe("Groq, set on the server");
  });

  it("reads each vendor's services off the shared capability matrix", () => {
    expect(keyServices("groq")).toEqual(["chat", "transcribe", "speak"]);
    expect(keyServices("anthropic")).toEqual(["chat"]);
    expect(keyServices("deepseek")).toEqual(["chat"]);
  });

  it("offers every chat vendor and never the classifier", () => {
    expect(PASTEABLE_PROVIDERS).not.toContain("typesafe");
    expect(PASTEABLE_PROVIDERS).toContain("anthropic");
  });
});
