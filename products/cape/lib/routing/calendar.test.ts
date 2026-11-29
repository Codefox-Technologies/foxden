import { describe, expect, it } from "vitest";
import { evaluateCalendar, type CalendarSpec } from "./calendar";

const weekdays = [1, 2, 3, 4, 5].map(day => ({ day, open: "08:00", close: "17:00" }));
function codefox(extra: Partial<CalendarSpec> = {}): CalendarSpec {
  return { id: "cal_test", timeZone: "Africa/Johannesburg", weekly: weekdays, holidayRule: "sunday-to-monday",
    days: new Map(), holidays: new Map([["2026-08-09", "National Women's Day"], ["2026-09-24", "Heritage Day"],
      ["2027-12-26", "Day of Goodwill"], ["2027-12-25", "Christmas Day"]]), ...extra };
}
// SAST is UTC+2 all year: 17:00 local is 15:00Z.
const at = (iso: string) => new Date(iso);

describe("business-hours calendar (02 §4.8)", () => {
  it("is open inside the weekly interval and closed at the 17:00 edge", () => {
    expect(evaluateCalendar(codefox(), at("2026-09-29T14:59:59.999Z"))).toMatchObject({ open: true, basis: "weekly", localTime: "16:59:59" });
    expect(evaluateCalendar(codefox(), at("2026-09-29T15:00:00.000Z"))).toMatchObject({ open: false, basis: "weekly", localTime: "17:00:00" });
    expect(evaluateCalendar(codefox(), at("2026-09-29T06:00:00.000Z"))).toMatchObject({ open: true, localTime: "08:00:00" });
    expect(evaluateCalendar(codefox(), at("2026-09-29T05:59:59.999Z"))).toMatchObject({ open: false });
  });

  it("evaluates in the calendar's zone, not UTC", () => {
    // 23:30Z on a Friday is 01:30 on Saturday in Johannesburg.
    expect(evaluateCalendar(codefox(), at("2026-10-02T23:30:00Z"))).toMatchObject({ open: false, localDate: "2026-10-03" });
    // 06:30Z on a Monday is 08:30 local: open.
    expect(evaluateCalendar(codefox(), at("2026-10-05T06:30:00Z"))).toMatchObject({ open: true, localDate: "2026-10-05" });
  });

  it("closes a weekday public holiday", () => {
    expect(evaluateCalendar(codefox(), at("2026-09-24T10:00:00Z"))).toMatchObject({ open: false, basis: "holiday", detail: "Heritage Day" });
  });

  it("observes a Sunday holiday on the Monday (SA rule)", () => {
    expect(evaluateCalendar(codefox(), at("2026-08-10T08:00:00Z"))).toMatchObject({ open: false, basis: "holiday-observed", detail: "National Women's Day" });
    // Without the rule the Monday is an ordinary working day.
    expect(evaluateCalendar(codefox({ holidayRule: "none" }), at("2026-08-10T08:00:00Z"))).toMatchObject({ open: true, basis: "weekly" });
    // The Tuesday after is ordinary.
    expect(evaluateCalendar(codefox(), at("2026-08-11T08:00:00Z"))).toMatchObject({ open: true });
    expect(evaluateCalendar(codefox(), at("2027-12-27T08:00:00Z"))).toMatchObject({ open: false, basis: "holiday-observed" });
  });

  it("lets a dated day force closed or open, and replace the hours", () => {
    const tuesday = at("2026-09-29T10:00:00Z");
    expect(evaluateCalendar(codefox({ days: new Map([["2026-09-29", { kind: "closed", intervals: null, reason: "offsite" }]]) }), tuesday))
      .toMatchObject({ open: false, basis: "declared-closed", detail: "offsite" });
    // `open` overrides a holiday and the weekly hours, all local day.
    expect(evaluateCalendar(codefox({ days: new Map([["2026-09-24", { kind: "open", intervals: null, reason: "test" }]]) }), at("2026-09-24T21:59:00Z")))
      .toMatchObject({ open: true, basis: "declared-open" });
    const short = codefox({ days: new Map([["2026-09-29", { kind: "hours", intervals: [{ open: "08:00", close: "12:00" }], reason: null }]]) });
    expect(evaluateCalendar(short, at("2026-09-29T09:59:00Z"))).toMatchObject({ open: true, basis: "declared-hours" });
    expect(evaluateCalendar(short, at("2026-09-29T10:00:00Z"))).toMatchObject({ open: false, basis: "declared-hours" });
  });

  it("refuses a malformed interval rather than guessing", () => {
    expect(() => evaluateCalendar(codefox({ weekly: [{ day: 2, open: "8am", close: "17:00" }] }), at("2026-09-29T10:00:00Z"))).toThrow("calendar_interval_invalid");
  });
});
