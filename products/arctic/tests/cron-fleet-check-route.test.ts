import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FleetRollupRow } from "@/lib/fleet-rollup";

/**
 * The fleet check at its HTTP boundary: the secret gate monitor.sh passes,
 * and the two views. The rules themselves are lib/fleet-alerts.test.ts; here
 * the rollup is whatever the test says the database holds.
 */
const mocks = vi.hoisted(() => ({ fleetRollup: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/fleet-rollup", () => ({ fleetRollup: mocks.fleetRollup }));

const BLOCKED: FleetRollupRow[] = [
  { platform: "google_meet", status: "failed", code: "join_blocked", day: 2, week: 2 },
  { platform: "google_meet", status: "done", code: null, day: 1, week: 20 },
];

/** A fresh route module per test: its cooldown is module state. */
async function route() {
  vi.resetModules();
  return (await import("@/app/api/cron/fleet-check/route")).GET;
}
const call = (GET: (req: Request) => Promise<Response>, query = "", secret: string | null = "the-cron-secret") =>
  GET(
    new Request(`http://app.test/api/cron/fleet-check${query}`, {
      headers: secret === null ? {} : { "x-cron-secret": secret },
    }),
  );

beforeEach(() => {
  process.env.CRON_SECRET = "the-cron-secret";
  mocks.fleetRollup.mockReset().mockResolvedValue(BLOCKED);
});

describe("/api/cron/fleet-check gate", () => {
  it("answers 503 when no CRON_SECRET is configured, rather than running open", async () => {
    delete process.env.CRON_SECRET;
    const res = await call(await route(), "?format=text", "anything");
    expect(res.status).toBe(503);
    expect(mocks.fleetRollup).not.toHaveBeenCalled();
  });

  it("refuses a missing or wrong secret without reading anything", async () => {
    const GET = await route();
    expect((await call(GET, "?format=text", null)).status).toBe(403);
    expect((await call(GET, "?format=text", "nope")).status).toBe(403);
    expect((await call(GET, "?format=text", "the-cron")).status).toBe(403);
    expect(mocks.fleetRollup).not.toHaveBeenCalled();
  });
});

describe("/api/cron/fleet-check views", () => {
  it("text: one due problem per line, then quiet for the day", async () => {
    const GET = await route();
    const first = await call(GET, "?format=text");
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toContain("text/plain");
    expect(await first.text()).toBe("2 join_blocked on google_meet in the last 24h\n");
    // monitor.sh runs every five minutes; the same problem must not page again.
    const second = await call(GET, "?format=text");
    expect(second.status).toBe(200);
    expect(await second.text()).toBe("");
  });

  it("text: an empty 200 when nothing is wrong", async () => {
    mocks.fleetRollup.mockResolvedValue([]);
    const res = await call(await route(), "?format=text");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
  });

  it("json: the rollup and every current problem, without using up the alert", async () => {
    const GET = await route();
    const res = await call(GET);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      rollup: BLOCKED,
      problems: [{ key: "join_blocked:google_meet", text: "2 join_blocked on google_meet in the last 24h" }],
    });
    // A person looking first does not swallow the monitor's next alert.
    expect(await (await call(GET, "?format=text")).text()).toBe("2 join_blocked on google_meet in the last 24h\n");
  });

  it("answers POST the same way", async () => {
    vi.resetModules();
    const { POST } = await import("@/app/api/cron/fleet-check/route");
    expect((await call(POST, "?format=text")).status).toBe(200);
  });
});
