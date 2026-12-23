/**
 * A set with no entry here still works: rows in `public_holidays` under a new id add a country with no code change,
 * named by its id and with no observance rule.
 */
type HolidayRule = "none" | "sunday-to-monday";
export interface HolidaySetInfo { name: string; rule: HolidayRule; zones: readonly string[] }

const KNOWN: Record<string, HolidaySetInfo> = {
  // A holiday that falls on a Sunday is also observed on the Monday (Public Holidays Act 36 of 1994, s 2(1)).
  za: { name: "South Africa", rule: "sunday-to-monday", zones: ["Africa/Johannesburg"] },
  // These sets' rows are already the days the line closes (substitute and observed days included), so no rule.
  "gb-eng": { name: "United Kingdom: England and Wales", rule: "none", zones: ["Europe/London"] },
  us: { name: "United States (federal)", rule: "none", zones: ["America/New_York", "America/Chicago", "America/Denver",
    "America/Los_Angeles", "America/Phoenix", "America/Anchorage", "Pacific/Honolulu"] },
  ae: { name: "United Arab Emirates", rule: "none", zones: ["Asia/Dubai"] },
};

export function holidaySetInfo(id: string): HolidaySetInfo {
  return KNOWN[id] ?? { name: id.toUpperCase(), rule: "none", zones: [] };
}

/** The set a calendar in `zone` most likely wants, among those available, or null: none is chosen for a zone no set names. */
export function suggestedHolidaySet(zone: string, available: readonly string[]): string | null {
  return available.find(id => holidaySetInfo(id).zones.includes(zone)) ?? null;
}
