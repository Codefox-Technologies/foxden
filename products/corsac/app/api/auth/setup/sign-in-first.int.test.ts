import { afterAll, describe, expect, it, vi } from "vitest";

/**
 * With a sign-in door configured (here Codefox), first boot asks for no password. The first admin is
 * whoever signs in as `SEED_OWNER_EMAIL` (`lib/auth/sso.ts`), so `/setup` draws no password form and its route makes
 * nobody: it sends the browser back to `/setup`, which says who and how.
 *
 * The suite shares one scratch database that other files leave users in, so first boot is stood in for here (a
 * `needsSetup` that answers yes); what is under test is the route's order — the door is decided before any form field
 * is read, and nothing is written.
 */
vi.hoisted(() => {
  process.env.CODEFOX_AUTH_ISSUER = "https://admin.codefox.test";
  process.env.SEED_OWNER_EMAIL = "owner@corsac.test";
});
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {} }) }));
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  needsSetup: async () => true,
}));

const { sql } = await import("drizzle-orm");
const { env } = await import("@/lib/config/env");
const { db } = await import("@/lib/db/client");
const { users } = await import("@/lib/db/schema");
const { firstBoot } = await import("@/lib/auth/codefox");
const { POST: setup } = await import("./route");

const owners = () => db.select().from(users).where(sql`lower(${users.email}) = 'owner@corsac.test'`);

afterAll(async () => {
  delete process.env.CODEFOX_AUTH_ISSUER;
  delete process.env.SEED_OWNER_EMAIL;
});

describe("first boot with Codefox sign-in configured", () => {
  it("names the owner and the door, so /setup draws no password form", () => {
    expect(firstBoot()).toEqual({ by: "sign_in", door: "codefox", owner: "owner@corsac.test" });
  });

  it("makes no password admin: whatever the form posts goes back to /setup", async () => {
    const res = await setup(new Request(`${env().BASE_URL}/api/auth/setup`, { method: "POST",
      headers: { origin: env().BASE_URL, "x-forwarded-for": "10.0.9.2" },
      body: new URLSearchParams({ email: "owner@corsac.test", name: "Owner", password: "correct-horse-battery" }) }));
    expect(res.status).toBe(303);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/setup");
    expect(await owners()).toEqual([]);
  });
});
