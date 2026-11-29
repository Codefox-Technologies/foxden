import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { encryptSecret, decryptSecret, CURRENT_KEY_VERSION } from "./crypto-core";

/**
 * Round-trip + key-rotation fallback for the token encryption core. We mutate
 * process.env per test to simulate the current/previous key pair, restoring it
 * afterwards. AES-256-GCM authenticates, so a wrong key must FAIL (throw), never
 * silently return garbage.
 */

const KEY_A = "key-alpha-0000000000000000000000000000";
const KEY_B = "key-bravo-1111111111111111111111111111";

describe("crypto-core encrypt/decrypt", () => {
  const saved: Record<string, string | undefined> = {};
  const ENVS = ["CALENDAR_TOKEN_KEY", "CALENDAR_TOKEN_KEY_PREVIOUS", "AUTH_SECRET"];

  beforeEach(() => {
    for (const k of ENVS) saved[k] = process.env[k];
    for (const k of ENVS) delete process.env[k];
  });
  afterEach(() => {
    for (const k of ENVS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("round-trips with the current key", () => {
    process.env.CALENDAR_TOKEN_KEY = KEY_A;
    const secret = "ya29.super-secret-refresh-token";
    const blob = encryptSecret(secret);
    expect(blob).not.toContain(secret); // ciphertext, not plaintext
    expect(decryptSecret(blob, CURRENT_KEY_VERSION)).toBe(secret);
  });

  it("falls back to AUTH_SECRET when CALENDAR_TOKEN_KEY is unset", () => {
    process.env.AUTH_SECRET = KEY_A;
    const blob = encryptSecret("token");
    expect(decryptSecret(blob)).toBe("token");
  });

  it("CALENDAR_TOKEN_KEY wins over AUTH_SECRET (identical precedence to stateSecret)", () => {
    process.env.CALENDAR_TOKEN_KEY = KEY_A;
    process.env.AUTH_SECRET = KEY_B; // different value — must be ignored
    const blob = encryptSecret("token");
    // Decrypts only because KEY_A (CALENDAR_TOKEN_KEY) was used, not AUTH_SECRET.
    expect(decryptSecret(blob)).toBe("token");
  });

  it("decrypts an old row during a rotation window via the previous key", () => {
    // Row was written under KEY_A (the old current).
    process.env.CALENDAR_TOKEN_KEY = KEY_A;
    const oldBlob = encryptSecret("old-token");
    const oldVersion = CURRENT_KEY_VERSION;

    // Rotate: KEY_B is now current, KEY_A demoted to previous.
    process.env.CALENDAR_TOKEN_KEY = KEY_B;
    process.env.CALENDAR_TOKEN_KEY_PREVIOUS = KEY_A;

    // New writes use KEY_B…
    const newBlob = encryptSecret("new-token");
    expect(decryptSecret(newBlob, CURRENT_KEY_VERSION)).toBe("new-token");
    // …and the old row still decrypts via the previous key in the ring.
    expect(decryptSecret(oldBlob, oldVersion)).toBe("old-token");
    // Even without a version hint, the ring fallback finds the right key.
    expect(decryptSecret(oldBlob)).toBe("old-token");
  });

  it("throws (never returns garbage) when no key in the ring can decrypt", () => {
    process.env.CALENDAR_TOKEN_KEY = KEY_A;
    const blob = encryptSecret("token");
    // Key rotated entirely away, no previous key kept → undecryptable.
    process.env.CALENDAR_TOKEN_KEY = KEY_B;
    delete process.env.CALENDAR_TOKEN_KEY_PREVIOUS;
    expect(() => decryptSecret(blob)).toThrow();
  });

  it("throws when no key material is configured at all", () => {
    expect(() => encryptSecret("x")).toThrow(/CALENDAR_TOKEN_KEY or AUTH_SECRET/);
  });

  it("still opens a calendar token written before the secretbox (base64 iv | tag | ciphertext), and writes v1", () => {
    process.env.CALENDAR_TOKEN_KEY = KEY_A;
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", createHash("sha256").update(KEY_A).digest(), iv);
    const ct = Buffer.concat([c.update("refresh-token", "utf8"), c.final()]);
    const old = Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
    expect(decryptSecret(old, CURRENT_KEY_VERSION)).toBe("refresh-token");
    expect(encryptSecret("refresh-token").startsWith("v1:")).toBe(true);
    process.env.CALENDAR_TOKEN_KEY = KEY_B;
    expect(() => decryptSecret(old)).toThrow();
  });
});
