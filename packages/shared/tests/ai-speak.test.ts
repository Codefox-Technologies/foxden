import { describe, expect, it } from "vitest";
import { AI_SPEAK_CONTRACT_VERSION, SPEAK_MAX_CHARS, SPEAK_META_HEADER, type AdminSpeakRequest } from "../src/ai/core.js";
import * as barrel from "../src/ai/index.js";

describe("speak contract (admin's POST /api/llm/speak)", () => {
  it("is exported from the ai barrel, with Groq's own 200-character ceiling", () => {
    expect(barrel.AI_SPEAK_CONTRACT_VERSION).toBe(AI_SPEAK_CONTRACT_VERSION);
    expect(SPEAK_META_HEADER).toBe("x-codefox-speak");
    expect(SPEAK_MAX_CHARS).toBe(200);
  });

  it("is v2: the request names a voice and never a model — admin routes the app's speak tier", () => {
    expect(AI_SPEAK_CONTRACT_VERSION).toBe(2);
    const body = { v: 2, voice: "hannah", input: "Hello", requestId: "r1" } satisfies AdminSpeakRequest;
    expect(Object.keys(body)).not.toContain("model");
  });
});
