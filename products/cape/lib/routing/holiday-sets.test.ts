import { describe, expect, it } from "vitest";

import { holidaySetInfo, suggestedHolidaySet } from "./holiday-sets";

describe("holiday sets", () => {
  const available = ["ae", "gb-eng", "us", "za"];

  it("0102: a zone suggests its country's set, among those the table holds", () => {
    expect(suggestedHolidaySet("Europe/London", available)).toBe("gb-eng");
    expect(suggestedHolidaySet("America/New_York", available)).toBe("us");
    expect(suggestedHolidaySet("Pacific/Honolulu", available)).toBe("us");
    expect(suggestedHolidaySet("Asia/Dubai", available)).toBe("ae");
    expect(suggestedHolidaySet("Africa/Johannesburg", available)).toBe("za");
    expect(suggestedHolidaySet("Asia/Dubai", ["za"])).toBeNull(); // not held, not suggested
    expect(suggestedHolidaySet("Europe/Paris", available)).toBeNull();
  });

  it("names each set; only South Africa shifts a Sunday holiday, an unknown set observes nothing", () => {
    expect(holidaySetInfo("gb-eng")).toMatchObject({ name: "United Kingdom: England and Wales", rule: "none" });
    expect(holidaySetInfo("us")).toMatchObject({ name: "United States (federal)", rule: "none" });
    expect(holidaySetInfo("ae")).toMatchObject({ name: "United Arab Emirates", rule: "none" });
    expect(holidaySetInfo("za").rule).toBe("sunday-to-monday");
    expect(holidaySetInfo("fr")).toEqual({ name: "FR", rule: "none", zones: [] });
  });
});
