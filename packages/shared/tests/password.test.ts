import { describe, expect, it } from "vitest";
import { assertPasswordPolicy, hashPassword, passwordNeedsRehash, verifyPassword, verifyUserPassword } from "../src/auth/password.ts";

describe("passwords", () => {
  it("hashes with argon2id and matches a real digest", async () => {
    const digest = await hashPassword("correct-horse-battery");
    expect(digest.startsWith("$argon2id$")).toBe(true);
    expect(await verifyUserPassword(digest, "correct-horse-battery")).toBe(true);
    expect(await verifyUserPassword(digest, "wrong")).toBe(false);
  });
  it("refuses an SSO user (no local password) instead of throwing", async () => {
    expect(await verifyUserPassword(null, "anything")).toBe(false);
  });
  it("treats a malformed digest as a failed match, not an error", async () => {
    expect(await verifyPassword("not-a-digest", "x")).toBe(false);
  });
  it("enforces the minimum length at the policy gate", () => {
    expect(() => assertPasswordPolicy("short")).toThrow(/at least 12/);
    expect(() => assertPasswordPolicy("long-enough-pw")).not.toThrow();
  });
});

describe("legacy scrypt hashes (Culpeo, before it joined the shared module)", () => {
  // A real digest written by products/communications/lib/auth/password.ts.
  const legacy = "scrypt$16384$8$1$Y29tbXVuaWNhdGlvbnMtYQ$BdLKhHDECjZMBpUdiLfJj4cjlGfu_RUrtdbn84U2U-s";

  it("refuses a wrong password against a legacy digest and flags it for re-hash", async () => {
    expect(await verifyPassword(legacy, "definitely-not-it")).toBe(false);
    expect(passwordNeedsRehash(legacy)).toBe(true);
    expect(passwordNeedsRehash(await hashPassword("correct-horse-battery"))).toBe(false);
  });

  it("verifies a digest in the legacy format", async () => {
    const { randomBytes, scryptSync } = await import("node:crypto");
    const salt = randomBytes(16);
    const digest = scryptSync("correct-horse-battery", salt, 32, { N: 16384, r: 8, p: 1 });
    const encoded = ["scrypt", 16384, 8, 1, salt.toString("base64url"), digest.toString("base64url")].join("$");
    expect(await verifyPassword(encoded, "correct-horse-battery")).toBe(true);
    expect(await verifyPassword(encoded, "correct-horse-batterz")).toBe(false);
  });

  it("refuses a tampered legacy digest instead of throwing", async () => {
    expect(await verifyPassword("scrypt$0$8$1$abc$def", "x")).toBe(false);
    expect(await verifyPassword("scrypt$16384$8$1$abc$def$extra", "x")).toBe(false);
  });

  it("caps the length at the policy gate", () => {
    expect(() => assertPasswordPolicy("x".repeat(257))).toThrow(/at most 256/);
  });
});
