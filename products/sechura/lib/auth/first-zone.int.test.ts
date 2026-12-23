import { sql } from "drizzle-orm";
import { beforeEach, expect, it, vi } from "vitest";

const company = vi.hoisted(() => {
  process.env.SEED_OWNER_EMAIL = "owner@sechura.test";
  return { profile: null as { timeZone?: string } | null };
});
vi.mock("@/lib/in-admin", async (original) => ({
  ...(await original<typeof import("@/lib/in-admin")>()),
  workspaceProfileNow: async () => company.profile,
}));
const { firstOwnerSignIn } = await import("./sso");
const { one, withCommandTx } = await import("@/lib/db/tx");
const { resetDb } = await import("@/lib/test/db");

beforeEach(resetDb);

it.each([[{ timeZone: "Africa/Johannesburg" }, "Africa/Johannesburg"], [{}, "Europe/London"], [null, "Europe/London"]])(
  "a first workspace made while Admin says %j runs on %s", async (profile, zone) => {
    company.profile = profile;
    const made = await withCommandTx(async (tx) => {
      await firstOwnerSignIn(tx, { email: "owner@sechura.test", name: "Olive" });
      return one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace`);
    });
    expect(made?.timezone).toBe(zone);
  });
