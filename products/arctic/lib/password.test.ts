import { describe, expect, it } from "vitest";
import {
  hashPassword,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  passwordPolicyError,
  verifyPassword,
  verifyUserPassword,
} from "./password";

const GOOD = "correct horse battery";

describe("password hashing", () => {
  it("writes argon2id with a per-user salt", async () => {
    const a = await hashPassword(GOOD);
    const b = await hashPassword(GOOD);
    expect(a).toMatch(/^\$argon2id\$/);
    // Same password, different salt, different hash.
    expect(a).not.toBe(b);
  });

  it("verifies the right password and refuses a wrong one", async () => {
    const h = await hashPassword(GOOD);
    await expect(verifyPassword(h, GOOD)).resolves.toBe(true);
    await expect(verifyPassword(h, GOOD + "!")).resolves.toBe(false);
    await expect(verifyPassword(h, "")).resolves.toBe(false);
  });

  it("refuses malformed or tampered hashes without throwing", async () => {
    const h = await hashPassword(GOOD);
    await expect(verifyPassword("", GOOD)).resolves.toBe(false);
    await expect(verifyPassword("argon2$x", GOOD)).resolves.toBe(false);
    await expect(verifyPassword(h.slice(0, -4), GOOD)).resolves.toBe(false);
  });

  it("enforces the length policy at hash time", async () => {
    expect(passwordPolicyError("x".repeat(MIN_PASSWORD_LENGTH - 1))).toMatch(/at least 12/);
    expect(passwordPolicyError("x".repeat(MIN_PASSWORD_LENGTH))).toBeNull();
    expect(passwordPolicyError("x".repeat(MAX_PASSWORD_LENGTH + 1))).toMatch(/at most/);
    await expect(hashPassword("short")).rejects.toThrow(/at least 12/);
  });

  it("refuses an over-long attempt even when its prefix matches", async () => {
    const pw = "y".repeat(MAX_PASSWORD_LENGTH);
    const h = await hashPassword(pw);
    await expect(verifyPassword(h, pw)).resolves.toBe(true);
    await expect(verifyPassword(h, pw + "y")).resolves.toBe(false);
  });

  it("answers false for an account with no hash, after doing the same work", async () => {
    await expect(verifyUserPassword(null, GOOD)).resolves.toBe(false);
    await expect(verifyUserPassword(undefined, GOOD)).resolves.toBe(false);
    await expect(verifyUserPassword(await hashPassword(GOOD), GOOD)).resolves.toBe(true);
  });
});
