import { beforeEach, describe, expect, it } from "vitest";

/**
 * A fresh install's day was read in Africa/Johannesburg, Codefox's own
 * zone, by three hard-coded fallbacks. `tenantZone` is now the one place that decides: the calendar's zone when the
 * tenant has one (an existing install, such as Codefox's own that 0007 seeded, keeps it), else UTC until Settings →
 * Hours is first saved. A fresh install's tenant, made by the engine's boot heal, has no calendar.
 */
const { db, sql } = await import("@/lib/db/client");
const { resetDb } = await import("@/lib/test/db");
const { calendars } = await import("@/lib/db/schema/calendar");
const { healFirstTenant } = await import("@/lib/auth/first-tenant");
const { FALLBACK_TIME_ZONE, putHours } = await import("@/lib/admin/hours");
const { reportingZone, tenantZone } = await import("./reporting-zone");

beforeEach(async () => { await resetDb(); });

describe("tenantZone", () => {
  it("an existing tenant's calendar zone is kept", async () => {
    await sql`INSERT INTO tenants (id, name) VALUES ('tnt_zoneexisting01', 'Codefox')`;
    await db.insert(calendars).values({ id: "cal_zoneexisting01", tenantId: "tnt_zoneexisting01", name: "Codefox business hours",
      timeZone: "Africa/Johannesburg", weekly: [{ day: 1, open: "08:00", close: "17:00" }], holidaySet: "za", holidayRule: "sunday-to-monday" });
    expect(await tenantZone("tnt_zoneexisting01")).toBe("Africa/Johannesburg");
    expect(await reportingZone()).toBe("Africa/Johannesburg");
  });

  it("a fresh install's tenant has no calendar and reads its day in UTC, never a country's, until Hours is saved", async () => {
    expect(FALLBACK_TIME_ZONE).toBe("UTC");
    expect(await reportingZone()).toBe("UTC");
    await sql`INSERT INTO users (id, email, name, role) VALUES ('usr_zonefreshadm01', 'owner@cape.test', 'Owner', 'admin')`;
    expect(await healFirstTenant()).toBe(true);
    const [{ id }] = await sql<{ id: string }[]>`SELECT id FROM tenants`;
    expect(await sql`SELECT id FROM calendars`).toHaveLength(0);
    expect(await tenantZone(id)).toBe("UTC");
    expect(await reportingZone()).toBe("UTC");
    // The admin's first save of Settings → Hours is what gives it a zone.
    await putHours({ userId: "usr_zonefreshadm01", req: new Request("http://cape.test/api/admin/hours", { method: "PUT" }) }, id, { timeZone: "America/Chicago" });
    expect(await tenantZone(id)).toBe("America/Chicago");
  });
});
