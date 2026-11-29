import { describe, expect, it } from "vitest";
import { CALLBACK_SLOTS, NEW_BOOKING, openSlots } from "./booking";

// 10:20 in Johannesburg (UTC+2 all year).
const now = Date.parse("2026-11-25T08:20:00Z");
const joburg = { ...NEW_BOOKING, on: true, zone: "Africa/Johannesburg", zoneSource: "number" as const };

describe("openSlots", () => {
  it("offers today's quick times from the next hour on, in the callee's own clock", () => {
    expect(openSlots(joburg, "2026-11-25", now)).toEqual(["11:00", "12:00", "13:00", "14:00", "15:00", "16:00", "17:00", "18:00", "19:00"]);
  });
  it("offers every quick time on a day inside the window", () => {
    expect(openSlots(joburg, "2026-11-26", now)).toEqual(CALLBACK_SLOTS);
  });
  it("stops at the 28-day edge: the last day up to now's wall time, nothing after it", () => {
    expect(openSlots(joburg, "2026-12-23", now)).toEqual(["08:00", "09:00", "10:00"]);
    expect(openSlots(joburg, "2026-12-24", now)).toEqual([]);
  });
  it("reads the day in the callee's zone, not the agent's", () => {
    // 10:20 in Johannesburg is 03:20 in New York: the whole working day is still ahead there.
    expect(openSlots({ ...joburg, zone: "America/New_York" }, "2026-11-25", now)).toEqual(CALLBACK_SLOTS);
  });
  it("offers nothing until the zone is read", () => {
    expect(openSlots({ ...joburg, zone: null }, "2026-11-26", now)).toEqual([]);
  });
});
