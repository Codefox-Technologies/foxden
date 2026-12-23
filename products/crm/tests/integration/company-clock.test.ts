import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const admin = vi.hoisted(() => ({ profile: null as { timeZone?: string; country?: string } | null, asked: 0 }));
vi.mock("@/modules/access/workspace-profile", async (original) => ({
  ...(await original<typeof import("@/modules/access/workspace-profile")>()),
  workspaceProfile: async () => (admin.asked++, admin.profile),
}));

describe("the business clock before anybody chose it here", () => {
  const box = { zone: process.env.BUSINESS_TIMEZONE, region: process.env.PHONE_REGION };
  const chosen = async () => {
    const [{ db }, { getSettings }, { configuredTimeZone }, { configuredPhoneRegion }] = await Promise.all([
      import("@/db/client"), import("@/modules/settings/registry"), import("@/common/time-zone"), import("@/common/phone-regions")]);
    await getSettings(db);
    return [configuredTimeZone(), configuredPhoneRegion()];
  };
  const store = async (rows: Record<string, string>) => {
    const { sql } = await import("@/db/client");
    await sql`delete from app_settings where key in ('business_timezone', 'phone_region')`;
    for (const [key, value] of Object.entries(rows)) await sql`insert into app_settings (key, value) values (${key}, ${value})`;
  };

  beforeEach(async () => {
    delete process.env.BUSINESS_TIMEZONE;
    delete process.env.PHONE_REGION;
    Object.assign(admin, { profile: null, asked: 0 });
    await store({});
  });
  afterAll(async () => {
    Object.assign(process.env, { BUSINESS_TIMEZONE: box.zone, PHONE_REGION: box.region });
    await store({});
  });

  it("is the company's, and asks for nothing more", async () => {
    expect(await chosen()).toEqual([undefined, undefined]);
    admin.profile = { timeZone: "Africa/Johannesburg", country: "ZA" };
    expect(await chosen()).toEqual(["Africa/Johannesburg", "ZA"]);
  });

  it("is this instance's own wherever somebody chose, and then Admin is not asked", async () => {
    admin.profile = { timeZone: "Africa/Johannesburg", country: "ZA" };
    await store({ business_timezone: "Europe/Paris" });
    expect(await chosen()).toEqual(["Europe/Paris", "ZA"]);
    await store({ business_timezone: "Europe/Paris", phone_region: "GB" });
    admin.asked = 0;
    expect(await chosen()).toEqual(["Europe/Paris", "GB"]);
    expect(admin.asked).toBe(0);
  });

  it("leaves the region to be picked for a country Fennec has no dialling plan for", async () => {
    admin.profile = { timeZone: "Atlantic/Reykjavik", country: "IS" };
    expect(await chosen()).toEqual(["Atlantic/Reykjavik", undefined]);
  });
});
