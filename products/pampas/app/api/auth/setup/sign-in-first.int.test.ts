import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * With a sign-in door configured (here Codefox), first boot asks for no password. The first admin is
 * whoever signs in as `SEED_OWNER_EMAIL` (`lib/auth/sso.ts`), so `/setup` draws no password form and its route makes
 * nobody: it sends the browser back to `/setup`, which says who and how.
 */
vi.hoisted(() => {
  process.env.CODEFOX_AUTH_ISSUER = "https://admin.codefox.test";
  process.env.SEED_OWNER_EMAIL = "owner@pampas.test";
});
afterAll(() => {
  delete process.env.CODEFOX_AUTH_ISSUER;
  delete process.env.SEED_OWNER_EMAIL;
});
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {} }) }));

const { env } = await import("@/lib/config/env");
const { db } = await import("@/lib/db/client");
const { resetDb } = await import("@/lib/test/db");
const { needsSetup } = await import("@/lib/auth/bootstrap");
const { firstBoot } = await import("@/lib/auth/codefox");
const { POST: setup } = await import("./route");

beforeEach(async () => {
  await resetDb();
});

describe("first boot with Codefox sign-in configured", () => {
  it("names the owner and the door, so /setup draws no password form", () => {
    expect(firstBoot()).toEqual({ by: "sign_in", door: "codefox", owner: "owner@pampas.test" });
  });

  it("makes no password admin: whatever the form posts goes back to /setup", async () => {
    const res = await setup(new Request(`${env().BASE_URL}/api/auth/setup`, { method: "POST",
      headers: { origin: env().BASE_URL, "x-forwarded-for": "10.0.9.3" },
      body: new URLSearchParams({ email: "owner@pampas.test", name: "Owner", password: "correct-horse-battery" }) }));
    expect(res.status).toBe(303);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/setup");
    expect(await needsSetup(db)).toBe(true);
  });
});
