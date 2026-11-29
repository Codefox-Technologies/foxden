/**
 * Public-holiday sets (0007, 0080): which country's gazetted holidays close a calendar. The dates are rows in
 * `public_holidays` under the set's id, so Settings → Hours offers every set the table holds; this module only says how to
 * name each one, which observance rule it carries, and which time zones suggest it. Pure, so the Hours page can use it.
 *
 * A set with no entry here still works: it is named by its id and observes nothing beyond its own dates. That is how
 * an operator adds another country without a code change, rows in `public_holidays` under a new id. A day declared ad hoc is a closed date on Settings → Hours.
 */
export type HolidayRule = "none" | "sunday-to-monday";
export interface HolidaySetInfo { name: string; rule: HolidayRule; zones: readonly string[] }

const KNOWN: Record<string, HolidaySetInfo> = {
  // Public Holidays Act 36 of 1994, s 2(1): a holiday that falls on a Sunday is also observed on the Monday.
  za: { name: "South Africa", rule: "sunday-to-monday", zones: ["Africa/Johannesburg"] },
  // 0102: these sets' rows are already the days the line closes (substitute and observed days included), so no rule.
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
