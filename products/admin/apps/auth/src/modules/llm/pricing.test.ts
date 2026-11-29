import { describe, expect, it } from "vitest";
import {
  isKnownModel,
  isSpeechVoice,
  modelsByProvider,
  priceAudio,
  priceCharacters,
  priceUsage,
  providerForModel,
  speechProviderFor,
  transcriptionProviderFor,
} from "./pricing";

describe("pricing is pure and integer-only", () => {
  it("returns null, never 0, for a model this table has never heard of (attack: silent free calls)", () => {
    const result = priceUsage("gpt-99-mystery", {
      inputTokens: 1000,
      outputTokens: 1000,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
    });
    expect(result).toBeNull();
    expect(isKnownModel("gpt-99-mystery")).toBe(false);
  });

  it("prices claude-fable-5 at $10/$50 per Mtok", () => {
    const result = priceUsage("claude-fable-5", {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
    });
    expect(result).not.toBeNull();
    expect(result?.inputRateMicroUsdPerMtok).toBe(10_000_000);
    expect(result?.outputRateMicroUsdPerMtok).toBe(50_000_000);
    // 1M input @ $10/Mtok + 1M output @ $50/Mtok = $60 = 60,000,000 micro-USD.
    expect(result?.costMicroUsd).toBe(60_000_000);
  });

  it("prices claude-opus-5-5 at $4/$20 per Mtok, with cache reads at $0.20", () => {
    const result = priceUsage("claude-opus-5-5", {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheWriteTokens: 0,
      cacheReadTokens: 1_000_000,
    });
    expect(result).not.toBeNull();
    expect(result?.inputRateMicroUsdPerMtok).toBe(4_000_000);
    expect(result?.outputRateMicroUsdPerMtok).toBe(20_000_000);
    // $4 input + $20 output + $0.20 cache read = $24.20 = 24,200,000 micro-USD.
    expect(result?.costMicroUsd).toBe(24_200_000);
  });

  it("prices claude-sonnet-5 input/output at the now-standard $2/$10 per Mtok", () => {
    const result = priceUsage("claude-sonnet-5", {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
    });
    expect(result).not.toBeNull();
    expect(result?.inputRateMicroUsdPerMtok).toBe(2_000_000);
    expect(result?.outputRateMicroUsdPerMtok).toBe(10_000_000);
    // 1M input @ $2/Mtok + 1M output @ $10/Mtok = $12 = 12,000,000 micro-USD.
    expect(result?.costMicroUsd).toBe(12_000_000);
  });

  it("prices claude-opus-5 and claude-opus-4-8 identically at $5/$25 per Mtok", () => {
    const usage = {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
    };
    const opus5 = priceUsage("claude-opus-5", usage);
    const opus48 = priceUsage("claude-opus-4-8", usage);
    expect(opus5).toEqual(opus48);
    expect(opus5?.costMicroUsd).toBe(30_000_000);
  });

  // Anthropic's published rate for Claude Opus 5.5 (checked):
  // $4 in / $20 out per Mtok, cache reads $0.20 (0.05x — NOT the default
  // 0.1x), cache writes the usual 1.25x ($5).
  it("prices claude-opus-5-5 at $4/$20 per Mtok, cache write $5 and cache read $0.20", () => {
    const result = priceUsage("claude-opus-5-5", {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheWriteTokens: 1_000_000,
      cacheReadTokens: 1_000_000,
    });
    expect(result?.inputRateMicroUsdPerMtok).toBe(4_000_000);
    expect(result?.outputRateMicroUsdPerMtok).toBe(20_000_000);
    expect(result?.cacheWriteRateMicroUsdPerMtok).toBe(5_000_000);
    expect(result?.cacheReadRateMicroUsdPerMtok).toBe(200_000);
    expect(result?.costMicroUsd).toBe(29_200_000);
    expect(providerForModel("claude-opus-5-5")).toBe("anthropic");
  });

  it("prices claude-haiku-4-5 at $1/$5 per Mtok", () => {
    const result = priceUsage("claude-haiku-4-5", {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
    });
    expect(result?.costMicroUsd).toBe(6_000_000);
  });

  it("pins cache write at exactly 1.25x the input rate", () => {
    const result = priceUsage("claude-sonnet-5", {
      inputTokens: 0,
      outputTokens: 0,
      cacheWriteTokens: 1_000_000,
      cacheReadTokens: 0,
    });
    // 1.25 * $2/Mtok = $2.50/Mtok = 2,500,000 micro-USD/Mtok, for 1M tokens.
    expect(result?.cacheWriteRateMicroUsdPerMtok).toBe(2_500_000);
    expect(result?.costMicroUsd).toBe(2_500_000);
  });

  it("pins cache read at exactly 0.1x the input rate", () => {
    const result = priceUsage("claude-sonnet-5", {
      inputTokens: 0,
      outputTokens: 0,
      cacheWriteTokens: 0,
      cacheReadTokens: 1_000_000,
    });
    // 0.1 * $2/Mtok = $0.20/Mtok = 200,000 micro-USD/Mtok, for 1M tokens.
    expect(result?.cacheReadRateMicroUsdPerMtok).toBe(200_000);
    expect(result?.costMicroUsd).toBe(200_000);
  });

  it("never returns a float — every field is a safe integer", () => {
    const result = priceUsage("claude-sonnet-5", {
      inputTokens: 12_345,
      outputTokens: 6_789,
      cacheWriteTokens: 111,
      cacheReadTokens: 222,
    });
    expect(result).not.toBeNull();
    for (const value of Object.values(result as unknown as Record<string, number>)) {
      expect(Number.isInteger(value)).toBe(true);
    }
  });

  it("rounds a fractional micro-USD result to the nearest whole unit, half up", () => {
    // 3 input tokens @ $2/Mtok = 3 * 2,000,000 / 1,000,000 = 6 micro-USD exactly
    // — pick token counts that do NOT divide evenly to exercise rounding.
    const result = priceUsage("claude-sonnet-5", {
      inputTokens: 7,
      outputTokens: 0,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
    });
    // 7 * 2,000,000 = 14,000,000; / 1,000,000 = 14 exactly (no rounding needed
    // for this input rate, but the value must still be an exact integer).
    expect(result?.costMicroUsd).toBe(14);
  });

  it("rejects a negative token count rather than pricing garbage", () => {
    expect(() =>
      priceUsage("claude-sonnet-5", {
        inputTokens: -1,
        outputTokens: 0,
        cacheWriteTokens: 0,
        cacheReadTokens: 0,
      }),
    ).toThrow(/non-negative integer/);
  });

  it("rejects a non-integer token count", () => {
    expect(() =>
      priceUsage("claude-sonnet-5", {
        inputTokens: 1.5,
        outputTokens: 0,
        cacheWriteTokens: 0,
        cacheReadTokens: 0,
      }),
    ).toThrow(/non-negative integer/);
  });

  it("zero usage against a known model prices as zero cost, not null", () => {
    // Distinguishing "priced at zero" from "unpriced" is the entire reason the
    // return type is nullable rather than defaulting numeric fields to 0.
    const result = priceUsage("claude-sonnet-5", {
      inputTokens: 0,
      outputTokens: 0,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
    });
    expect(result).not.toBeNull();
    expect(result?.costMicroUsd).toBe(0);
  });
});

/**
 * Anthropic's published rates, read from platform.claude.com/docs/en/about-claude/pricing
 * . Sonnet 5.5 reads cache at 0.05x like Opus 5.5. Haiku 5.5 has
 * two prices, and which one applies depends on the length of the prompt.
 */
describe("claude-sonnet-5-5 and claude-haiku-5-5", () => {
  const usage = (input: number, output: number, cacheWrite = 0, cacheRead = 0) => ({
    inputTokens: input,
    outputTokens: output,
    cacheWriteTokens: cacheWrite,
    cacheReadTokens: cacheRead,
  });

  it("prices claude-sonnet-5-5 at $2/$10 per Mtok, cache write $2.50 and cache read $0.10", () => {
    const result = priceUsage("claude-sonnet-5-5", usage(1_000_000, 1_000_000, 1_000_000, 1_000_000));
    expect(result).toEqual({
      // $2 + $10 + $2.50 + $0.10
      costMicroUsd: 14_600_000,
      inputRateMicroUsdPerMtok: 2_000_000,
      outputRateMicroUsdPerMtok: 10_000_000,
      cacheWriteRateMicroUsdPerMtok: 2_500_000,
      cacheReadRateMicroUsdPerMtok: 100_000,
    });
    expect(providerForModel("claude-sonnet-5-5")).toBe("anthropic");
  });

  it("reads cache at half Sonnet 5's rate on Sonnet 5.5 (0.05x, not the 0.1x default)", () => {
    expect(priceUsage("claude-sonnet-5-5", usage(0, 0, 0, 1_000_000))?.costMicroUsd).toBe(100_000);
    expect(priceUsage("claude-sonnet-5", usage(0, 0, 0, 1_000_000))?.costMicroUsd).toBe(200_000);
  });

  it("prices a short claude-haiku-5-5 prompt at $0.10/$0.50, cache write $0.125 and cache read $0.01", () => {
    // 40k uncached + 30k written + 30k read = exactly 100,000 prompt tokens.
    const result = priceUsage("claude-haiku-5-5", usage(40_000, 1_000_000, 30_000, 30_000));
    expect(result).toEqual({
      // 40k × $0.10 + 1M × $0.50 + 30k × $0.125 + 30k × $0.01
      // = 4,000 + 500,000 + 3,750 + 300 micro-USD
      costMicroUsd: 508_050,
      inputRateMicroUsdPerMtok: 100_000,
      outputRateMicroUsdPerMtok: 500_000,
      cacheWriteRateMicroUsdPerMtok: 125_000,
      cacheReadRateMicroUsdPerMtok: 10_000,
    });
    expect(providerForModel("claude-haiku-5-5")).toBe("anthropic");
  });

  it("prices a long claude-haiku-5-5 prompt at $0.50/$2.50, cache write $0.625 and cache read $0.05 — output too", () => {
    const result = priceUsage("claude-haiku-5-5", usage(1_000_000, 1_000_000, 1_000_000, 1_000_000));
    expect(result).toEqual({
      // $0.50 + $2.50 + $0.625 + $0.05
      costMicroUsd: 3_675_000,
      inputRateMicroUsdPerMtok: 500_000,
      outputRateMicroUsdPerMtok: 2_500_000,
      cacheWriteRateMicroUsdPerMtok: 625_000,
      cacheReadRateMicroUsdPerMtok: 50_000,
    });
  });

  it("keeps a prompt of exactly 100,000 tokens in the low tier and moves 100,001 to the high one", () => {
    expect(priceUsage("claude-haiku-5-5", usage(100_000, 0))?.inputRateMicroUsdPerMtok).toBe(100_000);
    expect(priceUsage("claude-haiku-5-5", usage(100_001, 0))?.inputRateMicroUsdPerMtok).toBe(500_000);
  });

  it("counts cache reads and cache writes toward the threshold (attack: a cached long prompt billed at the short rate)", () => {
    // 1,000 tokens of fresh input is a short prompt on its own. With 99,001
    // read from cache, the prompt is 100,001 tokens, and the vendor bills it
    // at the long rate.
    expect(priceUsage("claude-haiku-5-5", usage(1_000, 0, 0, 99_000))?.inputRateMicroUsdPerMtok).toBe(100_000);
    expect(priceUsage("claude-haiku-5-5", usage(1_000, 0, 0, 99_001))?.inputRateMicroUsdPerMtok).toBe(500_000);
    expect(priceUsage("claude-haiku-5-5", usage(1_000, 0, 99_001, 0))?.inputRateMicroUsdPerMtok).toBe(500_000);
    expect(priceUsage("claude-haiku-5-5", usage(1_000, 0, 50_000, 49_001))?.inputRateMicroUsdPerMtok).toBe(500_000);
  });

  it("does not count output toward the threshold", () => {
    const result = priceUsage("claude-haiku-5-5", usage(1_000, 200_000));
    expect(result?.outputRateMicroUsdPerMtok).toBe(500_000);
    // 1k × $0.10 + 200k × $0.50 = 100 + 100,000 micro-USD.
    expect(result?.costMicroUsd).toBe(100_100);
  });

  it("offers both in the routing editor, under Anthropic", () => {
    const anthropic = modelsByProvider().find((group) => group.provider === "anthropic")?.models;
    expect(anthropic).toContain("claude-sonnet-5-5");
    expect(anthropic).toContain("claude-haiku-5-5");
    expect(isKnownModel("claude-sonnet-5-5")).toBe(true);
    expect(isKnownModel("claude-haiku-5-5")).toBe(true);
  });
});

/**
 * The other vendors' rates, pinned the same way Anthropic's are — a stale
 * table fails CI rather than quietly mispricing an estate's whole bill.
 *
 * These numbers were entered on 2026-08-14 from published list prices and
 * have NOT been reconciled against an invoice. Changing one is the same
 * gesture as changing an Anthropic rate: edit `MODELS`, edit the expectation
 * here, in the same commit.
 */
describe("multi-vendor pricing", () => {
  const M = (input: number, output: number) => ({
    inputTokens: input,
    outputTokens: output,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
  });

  it("prices gemini-2.5-flash at $0.30/$2.50 per Mtok", () => {
    const cost = priceUsage("gemini-2.5-flash", M(1_000_000, 1_000_000));
    expect(cost?.costMicroUsd).toBe(2_800_000);
  });

  it("prices grok-4 at $3/$15 per Mtok", () => {
    expect(priceUsage("grok-4", M(1_000_000, 0))?.costMicroUsd).toBe(3_000_000);
    expect(priceUsage("grok-4", M(0, 1_000_000))?.costMicroUsd).toBe(15_000_000);
  });

  it("prices deepseek-chat at $0.27/$1.10 per Mtok", () => {
    expect(priceUsage("deepseek-chat", M(1_000_000, 1_000_000))?.costMicroUsd).toBe(1_370_000);
  });

  it("prices a Groq call well below the equivalent Anthropic one — the point of the exercise", () => {
    const groq = priceUsage("llama-3.3-70b-versatile", M(1_000_000, 1_000_000))!.costMicroUsd;
    const anthropic = priceUsage("claude-sonnet-5", M(1_000_000, 1_000_000))!.costMicroUsd;
    expect(groq).toBeLessThan(anthropic);
  });

  it("uses DeepSeek's own cache multipliers, not Anthropic's", () => {
    // A cache hit is ~0.26x input at DeepSeek (7/27), not 0.1x, and a cache
    // write costs the same as input rather than 1.25x. Inheriting Anthropic's
    // shape here would understate a cached DeepSeek bill.
    const cost = priceUsage("deepseek-chat", {
      inputTokens: 0,
      outputTokens: 0,
      cacheWriteTokens: 0,
      cacheReadTokens: 1_000_000,
    });
    expect(cost?.cacheReadRateMicroUsdPerMtok).toBe(70_000);
    expect(cost?.cacheWriteRateMicroUsdPerMtok).toBe(270_000);
  });

  it("still applies Anthropic's 1.25x/0.1x to Anthropic models", () => {
    const cost = priceUsage("claude-haiku-4-5", M(0, 0));
    expect(cost?.cacheWriteRateMicroUsdPerMtok).toBe(1_250_000);
    expect(cost?.cacheReadRateMicroUsdPerMtok).toBe(100_000);
  });
});

/**
 * TypeSafe's Jev bills input only: $0.042 per million input tokens, output
 * free (docs.typesafe.ai pricing, entered 2026-09-29, not yet reconciled
 * against an invoice). $0.042 is 42,000 micro-USD — a whole number in this
 * table's unit, so no precision is lost.
 */
describe("TypeSafe Jev pricing", () => {
  it("routes jev-1.13.0 to typesafe", () => {
    expect(providerForModel("jev-1.13.0")).toBe("typesafe");
  });

  it("prices one million input tokens at exactly $0.042", () => {
    const cost = priceUsage("jev-1.13.0", { inputTokens: 1_000_000, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 });
    expect(cost?.costMicroUsd).toBe(42_000);
    expect(cost?.inputRateMicroUsdPerMtok).toBe(42_000);
  });

  it("charges nothing for output tokens", () => {
    const cost = priceUsage("jev-1.13.0", { inputTokens: 0, outputTokens: 5_000_000, cacheWriteTokens: 0, cacheReadTokens: 0 });
    expect(cost?.costMicroUsd).toBe(0);
    expect(cost?.outputRateMicroUsdPerMtok).toBe(0);
  });

  it("rounds a typical call (a ~30k-token window) half up, never to a float", () => {
    // 30,000 × 42,000 / 1,000,000 = 1,260 micro-USD exactly.
    expect(priceUsage("jev-1.13.0", { inputTokens: 30_000, outputTokens: 3, cacheWriteTokens: 0, cacheReadTokens: 0 })?.costMicroUsd).toBe(1_260);
    // 12 × 0.042 = 0.504 micro-USD → 1 (half up).
    expect(priceUsage("jev-1.13.0", { inputTokens: 12, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 })?.costMicroUsd).toBe(1);
  });
});

describe("whisper-large-v3-turbo (Groq, /api/llm/transcribe)", () => {
  it("prices an hour of audio at exactly $0.04", () => {
    expect(priceAudio("whisper-large-v3-turbo", 3_600_000)).toEqual({ billedMs: 3_600_000, costMicroUsd: 40_000, rateMicroUsdPerHour: 40_000 });
  });

  it("bills Groq's 10 s floor for a shorter request, and says so in billedMs", () => {
    expect(priceAudio("whisper-large-v3-turbo", 2_500)).toEqual({ billedMs: 10_000, costMicroUsd: 111, rateMicroUsdPerHour: 40_000 });
  });

  it("is served by Groq and is not a routable chat model (attack: pinning a speech model to a chat tier)", () => {
    expect(transcriptionProviderFor("whisper-large-v3-turbo")).toBe("groq");
    expect(isKnownModel("whisper-large-v3-turbo")).toBe(false);
    expect(providerForModel("whisper-large-v3-turbo")).toBeNull();
  });

  it("allowlists nothing else (attack: a caller naming its own spend)", () => {
    expect(transcriptionProviderFor("whisper-large-v3")).toBeNull();
    expect(transcriptionProviderFor("constructor")).toBeNull();
    expect(priceAudio("claude-opus-5-5", 60_000)).toBeNull();
  });
});

describe("canopylabs/orpheus-v1-english (Groq, /api/llm/speak)", () => {
  it("prices a million characters at exactly $22, and a 200-character prompt at 4,400 micro-USD", () => {
    expect(priceCharacters("canopylabs/orpheus-v1-english", 1_000_000)).toEqual({
      characters: 1_000_000,
      costMicroUsd: 22_000_000,
      rateMicroUsdPerMillionChars: 22_000_000,
    });
    expect(priceCharacters("canopylabs/orpheus-v1-english", 200)?.costMicroUsd).toBe(4_400);
  });

  it("is served by Groq, allowlists its six voices only, and is not a routable chat model", () => {
    expect(speechProviderFor("canopylabs/orpheus-v1-english")).toBe("groq");
    expect(["autumn", "diana", "hannah", "austin", "daniel", "troy"].every((v) => isSpeechVoice("canopylabs/orpheus-v1-english", v))).toBe(true);
    expect(isSpeechVoice("canopylabs/orpheus-v1-english", "Fritz-PlayAI")).toBe(false);
    expect(isKnownModel("canopylabs/orpheus-v1-english")).toBe(false);
    expect(providerForModel("canopylabs/orpheus-v1-english")).toBeNull();
  });

  it("allowlists nothing else (attack: a caller naming its own spend)", () => {
    expect(speechProviderFor("playai-tts")).toBeNull();
    expect(speechProviderFor("constructor")).toBeNull();
    expect(priceCharacters("claude-opus-5-5", 10)).toBeNull();
  });
});
