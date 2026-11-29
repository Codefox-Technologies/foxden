import { describe, expect, it } from "vitest";
import { setupTokenMissing, setupTokenOk } from "./bootstrap";

/**
 * The password first boot (/setup, POST /api/auth/setup) opens only with the setup link's token, Cape's rule. Before
 * this, whoever reached a fresh password-mode install first became its admin, and /api/healthz said when.
 */
const token = "a-setup-token-of-some-length";

describe("setupTokenOk", () => {
  it("refuses everything in production when no token is configured", () => {
    const e = { NODE_ENV: "production" };
    expect(setupTokenOk(undefined, e)).toBe(false);
    expect(setupTokenOk("anything", e)).toBe(false);
    expect(setupTokenMissing(e)).toBe(true);
  });

  it("stays open on a dev box or in a test with no token configured", () => {
    expect(setupTokenOk(undefined, { NODE_ENV: "development" })).toBe(true);
    expect(setupTokenMissing({ NODE_ENV: "development" })).toBe(false);
  });

  it("with a token, opens for exactly that string and nothing else", () => {
    const e = { NODE_ENV: "production", PAMPAS_SETUP_TOKEN: token };
    expect(setupTokenOk(token, e)).toBe(true);
    expect(setupTokenOk(`${token}x`, e)).toBe(false);
    expect(setupTokenOk("", e)).toBe(false);
    expect(setupTokenOk(undefined, e)).toBe(false);
    expect(setupTokenOk(["array"], e)).toBe(false);
    expect(setupTokenMissing(e)).toBe(false);
  });
});
