import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { promptAudioUrl, verifyPromptAudioSignature } from "./files";

const SECRET = "cape-test-secret-0123456789abcdef0123456789";

describe("prompt audio signatures", () => {
  it("are the HMAC the hand-rolled code wrote, so a URL already handed to a carrier still plays", () => {
    const key = createHash("sha256").update("cape/prompt-audio/v1\0").update(SECRET).digest();
    const old = createHmac("sha256", key).update("pau_1").digest("hex").slice(0, 32);
    expect(promptAudioUrl("https://cape.example.test/", SECRET, "pau_1")).toBe(`https://cape.example.test/api/voice/prompt-audio/pau_1?s=${old}`);
    expect(verifyPromptAudioSignature(SECRET, "pau_1", old)).toBe(true);
  });

  it("attack: a signature for one prompt does not play another, and a wrong-length one is refused, not thrown on", () => {
    const sig = promptAudioUrl("https://x.test", SECRET, "pau_1").split("?s=")[1]!;
    expect(verifyPromptAudioSignature(SECRET, "pau_2", sig)).toBe(false);
    expect(verifyPromptAudioSignature(SECRET, "pau_1", sig.slice(0, 20))).toBe(false);
    expect(verifyPromptAudioSignature(SECRET, "pau_1", null)).toBe(false);
  });
});
