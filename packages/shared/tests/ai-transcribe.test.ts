import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  AI_TRANSCRIBE_CONTRACT_VERSION,
  capVocabulary,
  TRANSCRIBE_META_HEADER,
  TRANSCRIBE_VOCABULARY_MAX_CHARS,
  TRANSCRIBE_VOCABULARY_MAX_TERM_CHARS,
  TRANSCRIBE_VOCABULARY_MAX_TERMS,
  transcribeMetaJson,
  transcribeSignedBody,
  type AdminTranscribeRequest,
} from "../src/ai/core.js";
import * as barrel from "../src/ai/index.js";
import { signBody, signedGatewayPayload } from "../src/contracts/hmac.js";

describe("transcribe contract (admin's POST /api/llm/transcribe)", () => {
  it("is exported from the ai barrel, at v2 — the request names no model", () => {
    expect(barrel.AI_TRANSCRIBE_CONTRACT_VERSION).toBe(AI_TRANSCRIBE_CONTRACT_VERSION);
    expect(AI_TRANSCRIBE_CONTRACT_VERSION).toBe(2);
    expect(TRANSCRIBE_META_HEADER).toBe("x-codefox-transcribe");
    // A product cannot put a model on the v2 request: the type has no such key.
    const meta = { v: 2, requestId: "r1" } satisfies AdminTranscribeRequest;
    expect(Object.keys(meta)).not.toContain("model");
  });

  it("signs the metadata and the audio's digest, so swapped audio or swapped metadata does not verify", () => {
    const meta = transcribeMetaJson({ v: 2, language: "en", vocabulary: ["Codefox"], requestId: "r1" });
    const digest = (bytes: string) => createHash("sha256").update(bytes).digest("hex");
    const signed = (audio: string, m = meta) =>
      signBody(signedGatewayPayload("1700000000", "cape", "/api/llm/transcribe", transcribeSignedBody(m, digest(audio))), "s");
    expect(transcribeSignedBody(meta, "ab")).toBe(`${meta}.ab`);
    expect(signed("RIFF-one")).not.toBe(signed("RIFF-two"));
    expect(signed("RIFF-one")).not.toBe(signed("RIFF-one", meta.replace("Codefox", "Kodafox")));
  });

  it("writes the metadata as ASCII-only JSON, so a name past Latin-1 survives a header and parses back unchanged", () => {
    const meta = { v: 2, vocabulary: ["Łukasz", "Zoë", "東京", "🦊"], requestId: "r1" } satisfies AdminTranscribeRequest;
    const json = transcribeMetaJson(meta);
    expect(json).toMatch(/^[\x20-\x7e]+$/);
    expect(JSON.parse(json)).toEqual(meta);
    expect(() => new Headers({ [TRANSCRIBE_META_HEADER]: json })).not.toThrow();
  });
});

describe("capVocabulary: the hint's limits, the same on both sides", () => {
  it("trims, collapses spaces, and drops blanks, non-strings and repeats in any case — keeping the first spelling", () => {
    expect(capVocabulary(["  Codefox ", "Cape   AI", "", "  ", "codefox", 7, null, "Cape AI"])).toEqual(["Codefox", "Cape AI"]);
  });

  it("drops a term longer than the term limit rather than cutting a name in half", () => {
    const long = "x".repeat(TRANSCRIBE_VOCABULARY_MAX_TERM_CHARS + 1);
    expect(capVocabulary(["Cape", long, "Codefox"])).toEqual(["Cape", "Codefox"]);
  });

  it("stops at the term count and at the joined length, in order", () => {
    const many = Array.from({ length: TRANSCRIBE_VOCABULARY_MAX_TERMS + 10 }, (_, i) => `t${i}`);
    expect(capVocabulary(many)).toEqual(many.slice(0, TRANSCRIBE_VOCABULARY_MAX_TERMS));
    const wide = Array.from({ length: 30 }, (_, i) => `${String(i).padStart(2, "0")}${"w".repeat(TRANSCRIBE_VOCABULARY_MAX_TERM_CHARS - 2)}`);
    const kept = capVocabulary(wide);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.join(", ").length).toBeLessThanOrEqual(TRANSCRIBE_VOCABULARY_MAX_CHARS);
    expect(kept).toEqual(wide.slice(0, kept.length));
    // Cut where the next term would not fit, and nothing after the cut slips in.
    expect(kept.join(", ").length + 2 + wide[kept.length]!.length).toBeGreaterThan(TRANSCRIBE_VOCABULARY_MAX_CHARS);
    expect(capVocabulary([...wide.slice(0, kept.length + 1), "x"])).toEqual(kept);
  });

  it("keeps the header under admin's 4 KB metadata cap even when every character is escaped", () => {
    const worst = Array.from({ length: TRANSCRIBE_VOCABULARY_MAX_TERMS }, (_, i) =>
      "Ł".repeat(TRANSCRIBE_VOCABULARY_MAX_TERM_CHARS - 2) + String(i).padStart(2, "0"));
    const meta = transcribeMetaJson({ v: 2, language: "en", temperature: 0, vocabulary: capVocabulary(worst),
      requestId: "00000000-0000-0000-0000-000000000000", externalUserId: "u".repeat(200) });
    expect(Buffer.byteLength(meta)).toBeLessThan(4096);
  });
});
