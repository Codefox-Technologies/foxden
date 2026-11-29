import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { inArray } from "drizzle-orm";
import { newId } from "@/common/ids";
import { ownerSql } from "./owner";

/**
 * Anselm: drop the Dubai default for new installs. Where the box sets
 * no BUSINESS_TIMEZONE / PHONE_REGION, the instance's own rows decide; an
 * instance that already had data keeps Asia/Dubai and AE (migration 0135).
 */
describe("the business clock as instance configuration", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let reg: typeof import("@/modules/settings/registry");
  let env: typeof import("@/config/env");
  let adminId: string;
  const KEYS = ["business_timezone", "phone_region", "business_week", "business_hours", "business_holidays", "business_week_start"];

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    reg = await import("@/modules/settings/registry");
    env = await import("@/config/env");
    adminId = newId("usr");
    await db.insert(schema.users).values({ id: adminId, email: `${adminId}@clock.test`, name: "Clock admin", role: "admin" });
  });

  const forget = async () => {
    await db.delete(schema.appSettings).where(inArray(schema.appSettings.key, KEYS));
    await reg.getSettings(db);
  };
  beforeEach(forget);
  afterEach(async () => {
    vi.unstubAllEnvs();
    await forget();
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("is UTC and no region until a manager picks, then the pick, on every settings read", async () => {
    vi.stubEnv("BUSINESS_TIMEZONE", "");
    vi.stubEnv("PHONE_REGION", "");
    await reg.getSettings(db);
    expect(env.businessTimeZone()).toBe("UTC");
    expect(env.phoneRegion().code).toBe("NONE");
    await db.transaction(async (tx) => {
      await reg.setSetting(tx, "business_timezone", "Africa/Johannesburg", adminId);
      await reg.setSetting(tx, "phone_region", "za", adminId);
    });
    expect(env.businessTimeZone()).toBe("Africa/Johannesburg");
    expect(env.phoneRegion().code).toBe("ZA");
    const rows = await reg.listSettings(db);
    expect(rows.find((r) => r.key === "business_timezone")).toMatchObject({ value: "Africa/Johannesburg", source: "workspace", default: "UTC" });
    expect(rows.find((r) => r.key === "phone_region")).toMatchObject({ value: "ZA", source: "workspace", default: "NONE" });
    await expect(db.transaction((tx) => reg.setSetting(tx, "business_timezone", "Mars/Olympus", adminId))).rejects.toThrow(/not a time zone/);
    await expect(db.transaction((tx) => reg.setSetting(tx, "phone_region", "XX", adminId))).rejects.toThrow(/not a dialling region/);
  });

  it("leaves the box in charge where it sets them", async () => {
    vi.stubEnv("BUSINESS_TIMEZONE", "Asia/Dubai");
    await expect(db.transaction((tx) => reg.setSetting(tx, "business_timezone", "Europe/London", adminId))).rejects.toThrow(/BUSINESS_TIMEZONE/);
    expect((await reg.listSettings(db)).find((r) => r.key === "business_timezone")?.source).toBe("environment");
  });

  // Corwin, (Decisions 8 and 9): the working week, hours and holidays are the workspace's too.
  it("takes a Sunday to Thursday week, its hours and holidays from the workspace, and dates the SLA by them", async () => {
    vi.stubEnv("BUSINESS_TIMEZONE", "Asia/Dubai");
    for (const variable of ["BUSINESS_WEEK", "BUSINESS_HOURS", "BUSINESS_HOLIDAYS"]) vi.stubEnv(variable, "");
    await db.transaction(async (tx) => {
      await reg.setSetting(tx, "business_week", "sun-thu", adminId);
      await reg.setSetting(tx, "business_hours", "08:00-16:00", adminId);
      await reg.setSetting(tx, "business_holidays", "2026-07-27, 2026-07-26", adminId);
    });
    // As another process would: forget, then read settings.
    env.rememberStoredCalendar("BUSINESS_WEEK", undefined);
    await reg.getSettings(db);
    expect(env.businessWeek()).toEqual([0, 1, 2, 3, 4]);
    const rows = await reg.listSettings(db);
    expect(rows.find((r) => r.key === "business_week")).toMatchObject({ value: "0,1,2,3,4", source: "workspace", default: "1,2,3,4,5" });
    expect(rows.find((r) => r.key === "business_holidays")).toMatchObject({ value: ["2026-07-26", "2026-07-27"], source: "workspace" });
    // Thursday 23 July: Friday and Saturday are off, Sunday and Monday are holidays, so Tuesday 16:00 Dubai.
    const { firstResponseDueAt } = await import("@/common/business-days");
    expect(firstResponseDueAt(new Date("2026-07-23T06:00:00Z")).toISOString()).toBe("2026-07-28T12:00:00.000Z");
    await expect(db.transaction((tx) => reg.setSetting(tx, "business_week", "", adminId))).rejects.toThrow(/not a working week/);
    await expect(db.transaction((tx) => reg.setSetting(tx, "business_hours", "18:00-09:00", adminId))).rejects.toThrow(/not working hours/);
    // Blank holidays are none.
    await db.transaction((tx) => reg.setSetting(tx, "business_holidays", "", adminId));
    expect(env.businessHolidays()).toEqual([]);
  });

  // Corwin, (C2): a Sunday team's weeks start on Sunday, in reports and calendars.
  it("starts the week on the day the workspace names, in the engine's buckets and periods", async () => {
    vi.stubEnv("BUSINESS_TIMEZONE", "UTC");
    vi.stubEnv("BUSINESS_WEEK_START", "");
    const { runReport, periodWindow } = await import("@/modules/reporting/aggregate");
    const { businessWeekStart } = await import("@/common/business-days");
    const owner = newId("usr");
    await db.insert(schema.users).values({ id: owner, email: `${owner}@clock.test`, name: "Week rep" });
    const brandId = newId("br");
    await db.insert(schema.brands).values({ id: brandId, name: "Week brand", slug: brandId });
    // Sunday 18, Wednesday 21 and Sunday: one lead each.
    for (const day of ["2026-10-18", "2026-10-21", "2026-10-25"]) {
      const contact = newId("cnt");
      await db.insert(schema.contacts).values({ id: contact, firstName: day });
      await db.insert(schema.leads).values({ id: newId("lead"), contactId: contact, brandId, ownerId: owner, createdAt: new Date(`${day}T12:00:00Z`) });
    }
    const now = new Date("2026-10-28T12:00:00Z"); // a Wednesday
    const weeks = async () => {
      const r = await runReport(db, { object: "lead", groupBy: { field: "createdAt", bucket: "week" }, dateRange: { field: "createdAt", from: "2026-10-18", to: "2026-10-25" }, owner }, { now }, db);
      return r.kind === "series" ? r.points.map((p) => [p.bucket, p.value]) : r;
    };
    expect(await weeks()).toEqual([["2026-10-12", 1], ["2026-10-19", 2]]);
    expect(periodWindow({ field: "createdAt", preset: "this_week" }, now, 1)).toEqual({ from: "2026-10-26", to: "2026-11-02" });
    await db.transaction((tx) => reg.setSetting(tx, "business_week_start", "sun", adminId));
    expect((await reg.listSettings(db)).find((r) => r.key === "business_week_start")).toMatchObject({ value: 0, source: "workspace", default: 1 });
    expect(await weeks()).toEqual([["2026-10-18", 2], ["2026-10-25", 1]]);
    expect(periodWindow({ field: "createdAt", preset: "this_week" }, now, 1)).toEqual({ from: "2026-10-25", to: "2026-11-01" });
    expect(businessWeekStart(now, "UTC").toISOString()).toBe("2026-10-25T00:00:00.000Z");
    await expect(db.transaction((tx) => reg.setSetting(tx, "business_week_start", "someday", adminId))).rejects.toThrow(/not a day/);
  });

  it("keeps production's hours where its box sets BUSINESS_HOURS", async () => {
    vi.stubEnv("BUSINESS_HOURS", "09:00-20:00");
    await expect(db.transaction((tx) => reg.setSetting(tx, "business_hours", "08:00-16:00", adminId))).rejects.toThrow(/set on the box \(BUSINESS_HOURS\)/);
    expect(env.businessHours()).toEqual({ start: "09:00", end: "20:00" });
    expect((await reg.listSettings(db)).find((r) => r.key === "business_hours")).toMatchObject({ value: "09:00-20:00", source: "environment" });
  });

  it("keeps an instance that already had data on Asia/Dubai and AE, and a fresh one on neither", async () => {
    const migration = readFileSync(fileURLToPath(new URL("../../src/db/migrations/0135_business_clock.sql", import.meta.url)), "utf8")
      .replace(/^SET LOCAL.*$/m, "");
    vi.stubEnv("BUSINESS_TIMEZONE", "");
    vi.stubEnv("PHONE_REGION", "");
    // This database has brands (the seed's), as production does. The
    // migration runs as the owner, as it does in production (owner.ts).
    const owner = ownerSql();
    onTestFinished(() => owner.end({ timeout: 5 }));
    await owner.unsafe(migration);
    await reg.getSettings(db);
    expect(env.businessTimeZone()).toBe("Asia/Dubai");
    expect(env.phoneRegion().code).toBe("AE");
    // A choice already made is never overwritten.
    await db.transaction((tx) => reg.setSetting(tx, "business_timezone", "Europe/London", adminId));
    await owner.unsafe(migration);
    await reg.getSettings(db);
    expect(env.businessTimeZone()).toBe("Europe/London");
    // No brand yet, as on a fresh install when the migrations run: nothing is written.
    const fresh = await owner.begin(async (tx) => {
      await tx.unsafe("DELETE FROM app_settings WHERE key IN ('business_timezone', 'phone_region')");
      await tx.unsafe("CREATE TEMP TABLE brands (id text) ON COMMIT DROP");
      await tx.unsafe(migration);
      return tx.unsafe("SELECT key FROM app_settings WHERE key IN ('business_timezone', 'phone_region')");
    });
    expect(fresh).toHaveLength(0);
  });
});
