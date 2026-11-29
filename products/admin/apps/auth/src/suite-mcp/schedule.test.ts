import { describe, expect, it } from "vitest";
import {
  describeSchedule,
  MIN_INTERVAL_MINUTES,
  nextRunAt,
  parseSchedule,
  pausesJob,
  readSchedule,
  RESULT_SUMMARY_MAX_CHARS,
  summarizeResult,
  zonedToUtc,
  type Schedule,
} from "./schedule";

const NOW = Date.parse("2026-10-27T10:00:00Z"); // a Tuesday
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

describe("parseSchedule", () => {
  it("takes exactly one of runAt or repeat", () => {
    expect(parseSchedule({}, NOW).ok).toBe(false);
    expect(parseSchedule({ runAt: "2026-10-28T09:00:00Z", repeat: { everyMinutes: 60 } }, NOW).ok).toBe(false);
  });

  it("reads a one-off with its offset, normalised to UTC", () => {
    expect(parseSchedule({ runAt: "2026-10-28T09:00:00+01:00" }, NOW)).toEqual({
      ok: true,
      value: { kind: "once", runAt: "2026-10-28T08:00:00.000Z" },
    });
  });

  it("refuses a bare local time, whose meaning would be the server's timezone", () => {
    expect(parseSchedule({ runAt: "2026-10-28T09:00:00" }, NOW).ok).toBe(false);
  });

  it("refuses a one-off in the past or more than a year out", () => {
    expect(parseSchedule({ runAt: "2026-10-27T09:59:00Z" }, NOW).ok).toBe(false);
    expect(parseSchedule({ runAt: "2027-12-01T09:00:00Z" }, NOW).ok).toBe(false);
  });

  it(`refuses an interval under ${MIN_INTERVAL_MINUTES} minutes: a poll loop is not a schedule`, () => {
    expect(parseSchedule({ repeat: { everyMinutes: 1 } }, NOW).ok).toBe(false);
    expect(parseSchedule({ repeat: { everyMinutes: 14 } }, NOW).ok).toBe(false);
    expect(parseSchedule({ repeat: { everyMinutes: 15.5 } }, NOW).ok).toBe(false);
    expect(parseSchedule({ repeat: { everyMinutes: 15 } }, NOW)).toEqual({
      ok: true,
      value: { kind: "interval", everyMinutes: 15 },
    });
  });

  it("reads every weekday at 9 in a timezone", () => {
    expect(parseSchedule({ repeat: { at: "09:00", days: ["weekdays"], timezone: "Europe/London" } }, NOW)).toEqual({
      ok: true,
      value: { kind: "daily", at: "09:00", days: [1, 2, 3, 4, 5], timezone: "Europe/London" },
    });
  });

  it("defaults to every day in UTC, and folds names and aliases into sorted weekdays", () => {
    expect(parseSchedule({ repeat: { at: "07:30" } }, NOW)).toMatchObject({
      value: { days: [0, 1, 2, 3, 4, 5, 6], timezone: "UTC" },
    });
    expect(parseSchedule({ repeat: { at: "07:30", days: ["Sun", "weekend", "wed"] } }, NOW)).toMatchObject({
      value: { days: [0, 3, 6] },
    });
  });

  it("refuses a bad clock, day, timezone or a mix of the two repeat forms", () => {
    expect(parseSchedule({ repeat: { at: "9:00" } }, NOW).ok).toBe(false);
    expect(parseSchedule({ repeat: { at: "24:00" } }, NOW).ok).toBe(false);
    expect(parseSchedule({ repeat: { at: "09:00", days: ["someday"] } }, NOW).ok).toBe(false);
    expect(parseSchedule({ repeat: { at: "09:00", days: [] } }, NOW).ok).toBe(false);
    expect(parseSchedule({ repeat: { at: "09:00", timezone: "Mars/Olympus" } }, NOW).ok).toBe(false);
    expect(parseSchedule({ repeat: { everyMinutes: 60, at: "09:00" } }, NOW).ok).toBe(false);
  });
});

describe("nextRunAt", () => {
  const daily = (at: string, days: number[], timezone = "UTC"): Schedule => ({ kind: "daily", at, days, timezone });

  it("a one-off runs at its time once, then never", () => {
    const s: Schedule = { kind: "once", runAt: "2026-10-28T09:00:00.000Z" };
    expect(iso(nextRunAt(s, NOW, null))).toBe("2026-10-28T09:00:00.000Z");
    expect(nextRunAt(s, NOW, Date.parse(s.runAt))).toBeNull();
  });

  it("an interval keeps its own grid", () => {
    const s: Schedule = { kind: "interval", everyMinutes: 60 };
    expect(iso(nextRunAt(s, NOW, null))).toBe("2026-10-27T11:00:00.000Z");
    // Claimed 20 s late: the next is still on the hour.
    expect(iso(nextRunAt(s, NOW + 20_000, NOW))).toBe("2026-10-27T11:00:00.000Z");
  });

  it("a run missed while Admin was down is caught up once, never as a backlog", () => {
    const s: Schedule = { kind: "interval", everyMinutes: 15 };
    const due = NOW - 6 * 60 * 60_000; // six hours ago: 24 missed occurrences
    const next = nextRunAt(s, NOW, due)!;
    expect(next).toBeGreaterThan(NOW);
    expect(next - NOW).toBeLessThanOrEqual(15 * 60_000);
    // And the daily form: due yesterday, next is the next 09:00 after now.
    expect(iso(nextRunAt(daily("09:00", [0, 1, 2, 3, 4, 5, 6]), NOW, NOW - 25 * 3_600_000))).toBe("2026-10-28T09:00:00.000Z");
  });

  it("every weekday at 9 skips the weekend", () => {
    const s = daily("09:00", [1, 2, 3, 4, 5]);
    const friday = Date.parse("2026-10-30T09:30:00Z");
    expect(iso(nextRunAt(s, friday, null))).toBe("2026-11-02T09:00:00.000Z"); // Monday
    // Earlier the same day it is today.
    expect(iso(nextRunAt(s, Date.parse("2026-10-30T08:59:00Z"), null))).toBe("2026-10-30T09:00:00.000Z");
  });

  it("09:00 Europe/London is 08:00 UTC in summer time and 09:00 UTC after the clocks go back", () => {
    const s = daily("09:00", [0, 1, 2, 3, 4, 5, 6], "Europe/London");
    // Clocks went back on Sunday.
    expect(iso(nextRunAt(s, Date.parse("2026-10-24T07:00:00Z"), null))).toBe("2026-10-24T08:00:00.000Z");
    expect(iso(nextRunAt(s, Date.parse("2026-10-24T09:00:00Z"), null))).toBe("2026-10-25T09:00:00.000Z");
  });

  it("a time the clocks skip still runs that day, never skipping it", () => {
    const at = zonedToUtc(2026, 3, 29, 1, 30, "Europe/London");
    expect(new Date(at).toISOString().slice(0, 10)).toBe("2026-03-29");
    const s = daily("01:30", [0, 1, 2, 3, 4, 5, 6], "Europe/London");
    const next = nextRunAt(s, Date.parse("2026-03-28T23:00:00Z"), null)!;
    expect(new Date(next).toISOString().slice(0, 10)).toBe("2026-03-29");
  });

  it("works east of Greenwich across midnight", () => {
    const s = daily("08:00", [3], "Asia/Tokyo"); // Wednesdays, 08:00 JST = 23:00 UTC Tuesday
    expect(iso(nextRunAt(s, NOW, null))).toBe("2026-10-27T23:00:00.000Z");
  });
});

describe("describeSchedule / readSchedule", () => {
  it("says the schedule in words", () => {
    expect(describeSchedule({ kind: "daily", at: "09:00", days: [1, 2, 3, 4, 5], timezone: "Europe/London" })).toBe(
      "weekdays at 09:00 (Europe/London)",
    );
    expect(describeSchedule({ kind: "interval", everyMinutes: 60 })).toBe("every 60 minutes");
  });

  it("reads back what it wrote, and nothing it would not have", () => {
    const s: Schedule = { kind: "daily", at: "09:00", days: [1], timezone: "UTC" };
    expect(readSchedule(JSON.parse(JSON.stringify(s)))).toEqual(s);
    expect(readSchedule({ kind: "interval", everyMinutes: 1 })).toBeNull();
    expect(readSchedule({ kind: "cron", expr: "* * * * *" })).toBeNull();
    expect(readSchedule(null)).toBeNull();
  });
});

describe("pausesJob", () => {
  it("a lost grant, a suspension, a revoked or parked key pause the job", () => {
    for (const code of ["no_grant", "not_linked", "identity_suspended", "org_suspended", "key_revoked", "key_disabled", "cross_org_app"]) {
      expect(pausesJob("refused", code)).toBe(true);
    }
    expect(pausesJob("failed", "upstream_403")).toBe(true);
  });

  it("the daily ceiling and an ordinary failure do not", () => {
    expect(pausesJob("refused", "tool_call_limit_exceeded")).toBe(false);
    expect(pausesJob("failed", "upstream_timeout")).toBe(false);
    expect(pausesJob("succeeded", null)).toBe(false);
  });
});

describe("summarizeResult", () => {
  it("keeps the text, bounded, never the whole output", () => {
    const long = "x".repeat(10_000);
    const s = summarizeResult({ content: [{ type: "text", text: long }] })!;
    expect(s.length).toBe(RESULT_SUMMARY_MAX_CHARS);
    expect(summarizeResult({ content: [{ type: "text", text: "2 deals" }] })).toBe("2 deals");
    expect(summarizeResult(null)).toBeNull();
  });
});
