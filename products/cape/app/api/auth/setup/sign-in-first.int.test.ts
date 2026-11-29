import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * With Codefox sign-in configured, first boot asks for no password. The first admin is whoever signs in
 * as `SEED_OWNER_EMAIL` (`lib/auth/sso.ts`), so the password form is not drawn and its route makes nobody — not even
 * with the setup token, which guards only the password first boot of an install without Codefox.
 */
const TOKEN = "setup-token-for-the-sign-in-first-test";
vi.hoisted(() => {
  process.env.CODEFOX_AUTH_ISSUER = "https://admin.codefox.test";
  process.env.SEED_OWNER_EMAIL = "owner@codefox.ai";
  process.env.CAPE_SETUP_TOKEN = "setup-token-for-the-sign-in-first-test";
});
afterAll(() => {
  delete process.env.CODEFOX_AUTH_ISSUER;
  delete process.env.SEED_OWNER_EMAIL;
  delete process.env.CAPE_SETUP_TOKEN;
});
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {} }) }));

const { env } = await import("@/lib/config/env");
const { db } = await import("@/lib/db/client");
const { resetDb } = await import("@/lib/test/db");
const { needsSetup } = await import("@/lib/auth/bootstrap");
const { firstBoot } = await import("@/lib/auth/codefox");
const { POST: setup } = await import("./route");

beforeEach(async () => { await resetDb(); });

describe("first boot with Codefox sign-in configured", () => {
  it("names the owner and the door, so /setup draws no password form", () => {
    expect(firstBoot()).toEqual({ by: "sign_in", door: "codefox", owner: "owner@codefox.ai" });
  });

  it("refuses the password form even with the right token: back to /setup, and nobody made", async () => {
    const r = await setup(new Request(`${env().BASE_URL}/api/auth/setup`, { method: "POST",
      headers: { origin: env().BASE_URL, "x-forwarded-for": "10.0.9.1", "user-agent": "cape-setup-test" },
      body: new URLSearchParams({ email: "owner@codefox.ai", name: "Owner", password: "correct-horse-battery", token: TOKEN }) }));
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe(`${env().BASE_URL}/setup`);
    expect(await needsSetup(db)).toBe(true);
  });
});
