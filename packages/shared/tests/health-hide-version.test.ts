import { afterEach, describe, expect, it } from "vitest";
import { dbHealth } from "../src/http/health.ts";

// HEALTH_HIDE_VERSION=1 withholds the commit from the public readiness answer, without changing the
// status code, so the playground stops publishing the build while the deploy and updater (which read it over the
// box's own network) are unaffected.
const ok = () => Promise.resolve(1);
const down = () => Promise.reject(new Error("db"));

afterEach(() => { delete process.env.HEALTH_HIDE_VERSION; });

describe("HEALTH_HIDE_VERSION", () => {
  it("keeps the commit by default (off)", async () => {
    const res = await dbHealth(ok, "abc123");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, version: "abc123" });
  });
  it("nulls the version when set, and keeps the 200 status", async () => {
    process.env.HEALTH_HIDE_VERSION = "1";
    const res = await dbHealth(ok, "abc123");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version: null });
  });
  it("nulls the version on a 503 too (the status still says unhealthy)", async () => {
    process.env.HEALTH_HIDE_VERSION = "1";
    const res = await dbHealth(down, "abc123");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, version: null });
  });
});
