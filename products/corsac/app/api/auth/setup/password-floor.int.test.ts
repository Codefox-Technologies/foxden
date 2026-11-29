import { describe, expect, it, vi } from "vitest";

/**
 * The password first boot refuses what its form refuses, on the server too: a post that skips the form (a short
 * password, an empty field) goes back to /setup with a sentence and what was typed, never the password, and makes
 * nobody. Earlier the short password reached the policy and came back as a 500.
 *
 * First boot is stood in for (a `needsSetup` that answers yes), as in sign-in-first.int.test.ts.
 */
vi.hoisted(() => {
  delete process.env.CODEFOX_AUTH_ISSUER;
  delete process.env.GOOGLE_CLIENT_ID;
  process.env.CORSAC_SETUP_TOKEN = "floor-test-setup-token";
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
const { POST: setup } = await import("./route");

const post = (fields: Record<string, string>, ip: string) =>
  setup(new Request(`${env().BASE_URL}/api/auth/setup`, { method: "POST",
    headers: { origin: env().BASE_URL, "x-forwarded-for": ip },
    body: new URLSearchParams({ token: "floor-test-setup-token", ...fields }) }));

const floorUsers = () => db.select().from(users).where(sql`lower(${users.email}) = 'floor@corsac.test'`);

describe("the password first boot on the server", () => {
  it("sends a short password back to the form with a sentence, keeping the name and email", async () => {
    const res = await post({ name: "Floor", email: "floor@corsac.test", password: "short" }, "10.0.9.11");
    expect(res.status).toBe(303);
    const to = new URL(res.headers.get("location")!);
    expect(to.pathname).toBe("/setup");
    expect(to.searchParams.get("error")).toBe("password_short");
    expect(to.searchParams.get("token")).toBe("floor-test-setup-token");
    expect(to.searchParams.get("name")).toBe("Floor");
    expect(to.searchParams.get("email")).toBe("floor@corsac.test");
    expect(to.searchParams.has("password")).toBe(false);
    expect(await floorUsers()).toEqual([]);
  });

  it("sends an empty field back to the form rather than a bare 400", async () => {
    const res = await post({ name: "", email: "floor@corsac.test", password: "" }, "10.0.9.12");
    expect(res.status).toBe(303);
    expect(new URL(res.headers.get("location")!).searchParams.get("error")).toBe("missing");
    expect(await floorUsers()).toEqual([]);
  });
});
