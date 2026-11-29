import { describe, expect, it, vi } from "vitest";
import { outboundSwitches, testOnlySalesClock } from "./outbound";

// The test seams are read from the environment, not the database: the client is never reached.
vi.mock("@/lib/db/client", () => ({ db: {}, sql: {} }));

describe("the outbound test seams are refused in production", () => {
  it("review 3a M3: CAPE_TEST_ONLY_SELF_DIAL_E164 is refused in production: the worker will not start with it", () => {
    expect(() => outboundSwitches({ CAPE_OUTBOUND: "on", CAPE_TEST_ONLY_SELF_DIAL_E164: "+14125550123" }, "production")).toThrow(/CAPE_TEST_ONLY_SELF_DIAL_E164/);
    expect(outboundSwitches({ CAPE_OUTBOUND: "on", CAPE_TEST_ONLY_SELF_DIAL_E164: "+14125550123" }, "development"))
      .toEqual({ on: true, selfDialE164: "+14125550123", ownB2bSales: false, assumeDriver: false });
    expect(outboundSwitches({}, "production")).toEqual({ on: false, selfDialE164: null, ownB2bSales: false, assumeDriver: false });
    // Plan 03 P3 (D9): the own-B2B-sales setting is honoured only where the instance allows it, production included.
    expect(outboundSwitches({ CAPE_OUTBOUND: "on", CAPE_OWN_B2B_SALES: "allowed" }, "production")).toEqual({ on: true, selfDialE164: null, ownB2bSales: true, assumeDriver: false });
  });

  it("24 Nov 2026: Admin's switch writes 1, which turns outbound on as the older on does", () => {
    expect(outboundSwitches({ CAPE_OUTBOUND: "1" }, "production").on).toBe(true);
    expect(outboundSwitches({ CAPE_OUTBOUND: "on" }, "production").on).toBe(true);
  });

  it("stage 3c review M5: the sales clock seam refuses to run in production", () => {
    const env = process.env as Record<string, string | undefined>;
    const keep = env.NODE_ENV;
    env.NODE_ENV = "production";
    try { expect(() => testOnlySalesClock(() => new Date("2026-10-11T08:00:00Z"))).toThrow(/test seam/); } finally { env.NODE_ENV = keep; }
  });
});
