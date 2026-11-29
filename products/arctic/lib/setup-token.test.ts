import { describe, expect, it } from "vitest";
import { arcticSetupTokenMissing, arcticSetupTokenOk } from "./setup-token";

/**
 * First run (`/signin?setup=<token>`) opens only with ARCTIC_SETUP_TOKEN, the rule Cape, Corsac, Pampas and Library
 * share (`setupTokenOk`). Arctic names its own variable and reads the process environment, so these pin that reading.
 */
const token = "a-setup-token-of-some-length";

describe("arcticSetupTokenOk", () => {
  it("refuses everything in production when no token is configured", () => {
    const env = { NODE_ENV: "production" };
    expect(arcticSetupTokenOk(undefined, env)).toBe(false);
    expect(arcticSetupTokenOk("anything", env)).toBe(false);
    expect(arcticSetupTokenMissing(env)).toBe(true);
  });

  it("reads a blank or spaces-only token as not configured", () => {
    const env = { NODE_ENV: "production", ARCTIC_SETUP_TOKEN: "   " };
    expect(arcticSetupTokenOk("   ", env)).toBe(false);
    expect(arcticSetupTokenMissing(env)).toBe(true);
  });

  it("stays open on a dev box or in a test with no token configured", () => {
    expect(arcticSetupTokenOk(undefined, { NODE_ENV: "development" })).toBe(true);
    expect(arcticSetupTokenOk(undefined, { NODE_ENV: "test" })).toBe(true);
    expect(arcticSetupTokenMissing({ NODE_ENV: "development" })).toBe(false);
  });

  it("with a token, opens for exactly that string and nothing else", () => {
    const env = { NODE_ENV: "production", ARCTIC_SETUP_TOKEN: token };
    expect(arcticSetupTokenOk(token, env)).toBe(true);
    expect(arcticSetupTokenOk(`${token}x`, env)).toBe(false);
    expect(arcticSetupTokenOk(token.slice(0, -1), env)).toBe(false);
    expect(arcticSetupTokenOk("", env)).toBe(false);
    expect(arcticSetupTokenOk(undefined, env)).toBe(false);
    expect(arcticSetupTokenOk([token], env)).toBe(false);
    expect(arcticSetupTokenMissing(env)).toBe(false);
  });

  it("also applies outside production: a token set is required everywhere", () => {
    const env = { NODE_ENV: "development", ARCTIC_SETUP_TOKEN: token };
    expect(arcticSetupTokenOk(undefined, env)).toBe(false);
    expect(arcticSetupTokenOk(token, env)).toBe(true);
  });
});
