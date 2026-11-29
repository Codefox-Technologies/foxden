import { describe, expect, it } from "vitest";
import { calleeZones, salesWindow, SA_SALES_PROFILE } from "./window";

/** The SA marketing window (Plan 03 P3) at its edges: open and close to the millisecond, holidays and their observed
 * Mondays. The gazetted dates (0007's `za` set) are what the profile is given. */
const GAZETTED: Record<string, string> = {
  "2026-01-01": "New Year's Day", "2026-03-21": "Human Rights Day", "2026-04-03": "Good Friday", "2026-04-06": "Family Day",
  "2026-04-27": "Freedom Day", "2026-05-01": "Workers' Day", "2026-06-16": "Youth Day", "2026-08-09": "National Women's Day",
  "2026-09-24": "Heritage Day", "2026-12-16": "Day of Reconciliation", "2026-12-25": "Christmas Day", "2026-12-26": "Day of Goodwill",
  "2027-01-01": "New Year's Day", "2027-03-21": "Human Rights Day", "2027-03-26": "Good Friday", "2027-03-29": "Family Day",
  "2027-04-27": "Freedom Day", "2027-05-01": "Workers' Day", "2027-06-16": "Youth Day", "2027-08-09": "National Women's Day",
  "2027-09-24": "Heritage Day", "2027-12-16": "Day of Reconciliation", "2027-12-25": "Christmas Day", "2027-12-26": "Day of Goodwill",
};
const holidays = new Map(Object.entries(GAZETTED));

describe("the SA sales window (CPA profile)", () => {
  it("refuses the last 5 minutes before each close, to the millisecond, and says why", () => {
    // Wed close 20:00 SAST = 18:00Z; Sat close 13:00 SAST = 11:00Z.
    for (const close of [Date.UTC(2026, 9, 14, 18), Date.UTC(2026, 9, 17, 11)]) {
      expect(salesWindow(new Date(close - 5 * 60_000 - 1), holidays, true).open).toBe(true);
      for (let back = 5 * 60_000; back > 0; back -= 30_000) {
        const v = salesWindow(new Date(close - back), holidays, true);
        expect(v).toMatchObject({ open: false, basis: "last-minutes", profile: SA_SALES_PROFILE.id });
      }
      expect(salesWindow(new Date(close), holidays, true)).toMatchObject({ open: false, basis: "weekly" });
    }
  });

  it("opens on the minute: 08:00 weekdays, 09:00 Saturdays", () => {
    expect(salesWindow(new Date(Date.UTC(2026, 9, 14, 6) - 1), holidays, true).open).toBe(false);
    expect(salesWindow(new Date(Date.UTC(2026, 9, 14, 6)), holidays, true).open).toBe(true);
    expect(salesWindow(new Date(Date.UTC(2026, 9, 17, 7) - 1), holidays, true).open).toBe(false);
    expect(salesWindow(new Date(Date.UTC(2026, 9, 17, 7)), holidays, true).open).toBe(true);
  });

  it("names the holiday, and the Monday a Sunday holiday moves to", () => {
    expect(salesWindow(new Date(Date.UTC(2026, 8, 24, 8)), holidays, true)).toMatchObject({ open: false, basis: "holiday", detail: "Heritage Day" });
    expect(salesWindow(new Date(Date.UTC(2026, 7, 10, 8)), holidays, true)).toMatchObject({ open: false, basis: "holiday-observed", detail: "National Women's Day" });
  });

  it("review I3: a day the line's calendar declares closed (an election day) closes the profile too — it can only tighten it", () => {
    const election = new Map([["2026-11-04", "Local government elections"]]);
    expect(salesWindow(new Date(Date.UTC(2026, 10, 4, 8)), holidays, true, election))
      .toMatchObject({ open: false, basis: "declared-closed", detail: "Local government elections" });
    expect(salesWindow(new Date(Date.UTC(2026, 10, 5, 8)), holidays, true, election).open).toBe(true);
    // Never wider: a closed date on a Sunday is still closed, and nothing opens a holiday.
    expect(salesWindow(new Date(Date.UTC(2026, 8, 24, 8)), holidays, true, new Map()).open).toBe(false);
  });

  it("refuses a year whose holidays are not loaded rather than reading it as a year without holidays", () => {
    const tuesday2028 = new Date(Date.UTC(2028, 2, 21, 8)); // Human Rights Day 2028, a Tuesday
    expect(salesWindow(tuesday2028, new Map(), false)).toMatchObject({ open: false, basis: "holidays-unknown", detail: "no 2028 holidays loaded" });
  });
});

describe("calleeZones and the home country", () => {
  it("leaves a South African number to the line's hours on a South African install", () => {
    expect(calleeZones("ZA")).toBeNull();
    expect(calleeZones("ZA", "ZA")).toBeNull();
  });
  it("times a South African number in its own day when the install's home is elsewhere", () => {
    expect(calleeZones("ZA", "GB")).toEqual(["Africa/Johannesburg"]);
  });
  it("still times a number abroad in its own zones", () => {
    expect(calleeZones("GB", "ZA")).toEqual(["Europe/London"]);
    expect(calleeZones(null, "GB")).toBeNull();
  });
});
