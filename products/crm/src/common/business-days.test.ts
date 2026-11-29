import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addBusinessDays,
  agreedAt,
  businessDateString,
  businessDayBounds,
  businessDaysAgo,
  businessIsoString,
  businessMonth,
  businessWallClock,
  businessWeekStart,
  closeOfBusiness,
  closeOfBusinessIn,
  firstResponseDueAt,
  isBusinessDay,
  isWithinBusinessHours,
  morningDigestClock,
  nextSendWindow,
  parseBusinessInstant,
} from "./business-days";
import { parseBusinessWeek, rememberStoredCalendar } from "@/config/env";

// UAE: UTC+04, weekend Sat/Sun, work week Mon–Fri.
// 2026-07-20 is a Monday.

describe("isBusinessDay", () => {
  it("treats Monday–Friday as business days", () => {
    expect(isBusinessDay(new Date("2026-07-20T10:00:00Z"))).toBe(true); // Mon
    expect(isBusinessDay(new Date("2026-07-23T10:00:00Z"))).toBe(true); // Thu
    expect(isBusinessDay(new Date("2026-07-24T10:00:00Z"))).toBe(true); // Fri
  });
  it("treats Saturday and Sunday as weekend", () => {
    expect(isBusinessDay(new Date("2026-07-25T10:00:00Z"))).toBe(false); // Sat
    expect(isBusinessDay(new Date("2026-07-26T10:00:00Z"))).toBe(false); // Sun
  });
  it("uses Dubai local date at UTC midnight boundaries", () => {
    // 21:30 UTC Friday = 01:30 Saturday in Dubai → weekend
    expect(isBusinessDay(new Date("2026-07-24T21:30:00Z"))).toBe(false);
  });
});

describe("firstResponseDueAt", () => {
  it("is due 18:00 Dubai the next business day for a Monday lead", () => {
    const due = firstResponseDueAt(new Date("2026-07-20T09:00:00Z")); // Mon morning
    expect(due.toISOString()).toBe("2026-07-21T14:00:00.000Z"); // Tue 18:00 Dubai
  });
  it("skips the Sat/Sun weekend for a Friday lead", () => {
    const due = firstResponseDueAt(new Date("2026-07-24T10:00:00Z")); // Fri
    expect(due.toISOString()).toBe("2026-07-27T14:00:00.000Z"); // Mon 18:00 Dubai
  });
  it("a Thursday lead is due Friday", () => {
    const due = firstResponseDueAt(new Date("2026-07-23T10:00:00Z")); // Thu
    expect(due.toISOString()).toBe("2026-07-24T14:00:00.000Z"); // Fri 18:00 Dubai
  });
  // PROC-03: the team's window, in business days, each one skipping the weekend.
  it("counts the team's business days: a Thursday lead given two is due Monday", () => {
    const due = firstResponseDueAt(new Date("2026-07-23T10:00:00Z"), undefined, 2); // Thu
    expect(due.toISOString()).toBe("2026-07-27T14:00:00.000Z"); // Mon 18:00 Dubai
  });
});

describe("addBusinessDays", () => {
  it("skips the weekend", () => {
    // Thu + 2 business days = Fri, then skip Sat/Sun → Monday
    const result = addBusinessDays(new Date("2026-07-23T10:00:00Z"), 2);
    expect(result.toISOString()).toBe("2026-07-27T10:00:00.000Z");
  });
});

describe("send window", () => {
  it("accepts a mid-day business timestamp", () => {
    expect(isWithinBusinessHours(new Date("2026-07-20T09:00:00Z"))).toBe(true); // 13:00 Dubai Mon
  });
  it("rejects evenings and weekends", () => {
    expect(isWithinBusinessHours(new Date("2026-07-20T18:30:00Z"))).toBe(false); // 22:30 Dubai
    expect(isWithinBusinessHours(new Date("2026-07-25T09:00:00Z"))).toBe(false); // Saturday
  });
  it("pushes a Saturday send to Monday 09:00 Dubai", () => {
    const next = nextSendWindow(new Date("2026-07-25T10:00:00Z"));
    expect(next.toISOString()).toBe("2026-07-27T05:00:00.000Z");
  });
  it("pushes a late-night send to next morning", () => {
    const next = nextSendWindow(new Date("2026-07-20T22:00:00Z")); // 02:00 Dubai Tue
    expect(next.toISOString()).toBe("2026-07-21T05:00:00.000Z"); // Tue 09:00 Dubai
  });
});

describe("businessDateString", () => {
  it("returns the Dubai calendar date, rolling over at Dubai midnight", () => {
    // 21:00 UTC = 01:00 next-day Dubai
    expect(businessDateString(new Date("2026-07-24T21:00:00Z"))).toBe("2026-07-25");
    // 19:00 UTC = 23:00 same-day Dubai
    expect(businessDateString(new Date("2026-07-24T19:00:00Z"))).toBe("2026-07-24");
  });
});

describe("the business zone", () => {
  const DUBAI = "Asia/Dubai";
  const JOBURG = "Africa/Johannesburg";
  const LONDON = "Europe/London";

  // The tests' clock is the vitest config's fixture (Codefox's), not a product default.
  it("runs on Dubai's day where the instance is on Dubai", () => {
    // 21:00 UTC is already tomorrow in Dubai (+4); 19:00 UTC is not.
    expect(businessDateString(new Date("2026-07-24T21:00:00Z"))).toBe("2026-07-25");
    expect(businessDateString(new Date("2026-07-24T19:00:00Z"))).toBe("2026-07-24");
  });

  it("buckets the day differently in Johannesburg, which is the point", () => {
    // +2, so the roll happens at 22:00 UTC rather than 20:00.
    expect(businessDateString(new Date("2026-07-24T21:00:00Z"), JOBURG)).toBe("2026-07-24");
    expect(businessDateString(new Date("2026-07-24T21:00:00Z"), DUBAI)).toBe("2026-07-25");
  });

  it("resolves a wall clock to the right instant in each zone", () => {
    expect(businessWallClock("2026-07-24", "08:00", DUBAI).toISOString()).toBe("2026-07-24T04:00:00.000Z");
    expect(businessWallClock("2026-07-24", "08:00", JOBURG).toISOString()).toBe("2026-07-24T06:00:00.000Z");
  });

  // The reason this is Intl and not a compiled offset. A fixed +00:00 for
  // London would be an hour wrong from late March to late October.
  it("follows daylight saving in a zone that has it", () => {
    expect(businessWallClock("2026-01-15", "09:00", LONDON).toISOString()).toBe("2026-01-15T09:00:00.000Z");
    expect(businessWallClock("2026-07-15", "09:00", LONDON).toISOString()).toBe("2026-07-15T08:00:00.000Z");
  });

  it("gives a day exactly 24 hours long outside a DST change, and 23 across one", () => {
    const ordinary = businessDayBounds(new Date("2026-07-15T12:00:00Z"), JOBURG);
    expect(ordinary.end.getTime() - ordinary.start.getTime()).toBe(24 * 3_600_000);
    const springForward = businessDayBounds(new Date("2026-03-29T12:00:00Z"), LONDON);
    expect(springForward.end.getTime() - springForward.start.getTime()).toBe(23 * 3_600_000);
  });

  it("puts the SLA deadline on the local 18:00, not on Dubai's", () => {
    const received = new Date("2026-07-20T06:00:00Z"); // a Monday morning
    expect(firstResponseDueAt(received, DUBAI).toISOString()).toBe("2026-07-21T14:00:00.000Z");
    expect(firstResponseDueAt(received, JOBURG).toISOString()).toBe("2026-07-21T16:00:00.000Z");
  });

  it("still skips the weekend in either zone", () => {
    const friday = new Date("2026-07-24T06:00:00Z");
    for (const zone of [DUBAI, JOBURG]) {
      const due = firstResponseDueAt(friday, zone);
      expect(businessDateString(due, zone)).toBe("2026-07-27"); // Monday
      expect(isBusinessDay(new Date("2026-07-25T10:00:00Z"), zone)).toBe(false); // Saturday
      expect(isBusinessDay(new Date("2026-07-26T10:00:00Z"), zone)).toBe(false); // Sunday
    }
  });
});

/**
 * The module's whole argument for `Intl` over a compiled offset is that a DST
 * zone must be right all year. That was proved for `businessWallClock` and
 * `businessDayBounds` only — while the three functions that actually WRITE
 * stored deadlines walked days in fixed 24-hour steps, which is an hour wrong
 * across every transition. These are the tests for the claim as made.
 */
describe("day arithmetic across a DST change", () => {
  const LONDON = "Europe/London";
  const BEIRUT = "Asia/Beirut"; // spring-forward at 00:00, not 01:00
  const JOBURG = "Africa/Johannesburg"; // no DST at all

  /** The wall clock a zone reads at an instant, as "YYYY-MM-DD HH:mm". */
  const wall = (d: Date, zone: string) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .format(d)
      .replace(",", "");

  it("keeps the time of day when adding business days across spring-forward", () => {
    // Friday 10:00 London. +1 business day = Monday the 30th,
    // with BST having started on the Sunday in between.
    const friday = new Date("2026-03-27T10:00:00Z"); // 10:00 GMT
    expect(wall(friday, LONDON)).toBe("2026-03-27 10:00");
    expect(wall(addBusinessDays(friday, 1, LONDON), LONDON)).toBe("2026-03-30 10:00");
  });

  it("keeps the time of day across autumn fall-back too", () => {
    // Friday 10:00 BST. +1 business day = Monday the 26th,
    // after the clocks went back on the Sunday.
    const friday = new Date("2026-10-23T09:00:00Z"); // 10:00 BST
    expect(wall(friday, LONDON)).toBe("2026-10-23 10:00");
    expect(wall(addBusinessDays(friday, 1, LONDON), LONDON)).toBe("2026-10-26 10:00");
  });

  it("puts the SLA deadline on 18:00 local even when a transition intervenes", () => {
    const friday = new Date("2026-03-27T09:00:00Z");
    expect(wall(firstResponseDueAt(friday, LONDON), LONDON)).toBe("2026-03-30 18:00");
    // And unchanged in a zone with no DST, which is the regression guard.
    expect(wall(firstResponseDueAt(friday, JOBURG), JOBURG)).toBe("2026-03-30 18:00");
  });

  it("nextSendWindow always lands inside the window it promises", () => {
    for (const zone of [LONDON, BEIRUT, JOBURG]) {
      for (const iso of [
        "2026-03-27T20:00:00Z", // Friday evening -> Monday
        "2026-03-28T12:00:00Z", // Saturday
        "2026-03-29T02:00:00Z", // the transition day itself
        "2026-10-24T12:00:00Z", // Saturday before fall-back
        "2026-10-25T23:30:00Z", // the fall-back night
      ]) {
        const when = nextSendWindow(new Date(iso), zone);
        expect(isWithinBusinessHours(when, zone)).toBe(true);
        expect(when.getTime()).toBeGreaterThanOrEqual(new Date(iso).getTime());
      }
    }
  });

  // A zone whose clocks change AT midnight: the hour 00:00 does not exist that
  // day, so a naive resolution lands at 23:00 on the day before and the "start
  // of the day" falls outside the day.
  it("starts a day inside that day even when midnight does not exist", () => {
    const bounds = businessDayBounds(new Date("2026-03-29T12:00:00Z"), BEIRUT);
    expect(businessDateString(bounds.start, BEIRUT)).toBe("2026-03-29");
    expect(bounds.start.getTime()).toBeLessThan(bounds.end.getTime());
    expect(businessDateString(new Date(bounds.end.getTime() - 1), BEIRUT)).toBe("2026-03-29");
  });

  it("returns an Invalid Date for malformed input rather than throwing", () => {
    expect(() => businessWallClock("not-a-date", "nonsense")).not.toThrow();
    expect(businessWallClock("not-a-date", "nonsense").getTime()).toBeNaN();
    expect(businessWallClock("", "").getTime()).toBeNaN();
    expect(businessWallClock("2026-13-99", "99:99").getTime()).not.toBeNaN(); // rolls over, still a real instant
  });
});

describe("businessDaysAgo", () => {
  // Bastian's PRD, section 8 item 13: every report period starts at
  // business midnight, never at "now minus N days".
  it("is midnight on the business clock, N days before the business day now is in", () => {
    // 21:00 UTC is already 01:00 on the 28th in Dubai.
    expect(businessDaysAgo(30, new Date("2026-09-27T21:00:00Z"), "Asia/Dubai").toISOString()).toBe(
      "2026-08-28T20:00:00.000Z",
    );
    expect(businessDaysAgo(30, new Date("2026-09-27T06:00:00Z"), "Asia/Dubai").toISOString()).toBe(
      "2026-08-27T20:00:00.000Z",
    );
    expect(businessDaysAgo(0, new Date("2026-09-27T06:00:00Z"), "Asia/Dubai").toISOString()).toBe(
      "2026-09-26T20:00:00.000Z",
    );
  });

  it("stays on midnight across a daylight-saving change", () => {
    // London went from +01:00 to +00:00; is still +01:00.
    expect(businessDaysAgo(30, new Date("2026-10-31T12:00:00Z"), "Europe/London").toISOString()).toBe(
      "2026-09-30T23:00:00.000Z",
    );
  });
});

describe("businessWeekStart", () => {
  const DUBAI = "Asia/Dubai";

  it("is Monday midnight in the business zone, as an instant", () => {
    // Friday midday Dubai.
    const start = businessWeekStart(new Date("2026-09-25T08:00:00Z"), DUBAI);
    expect(start.toISOString()).toBe("2026-09-20T20:00:00.000Z"); // Mon 00:00 +04
    expect(businessDateString(start, DUBAI)).toBe("2026-09-21");
  });

  it("counts Sunday as the end of the week, not the start of the next", () => {
    const start = businessWeekStart(new Date("2026-09-27T12:00:00Z"), DUBAI);
    expect(businessDateString(start, DUBAI)).toBe("2026-09-21");
  });

  it("follows the business zone across midnight, where UTC still says Sunday", () => {
    // 01:00 Monday in Dubai is 21:00 Sunday UTC: a UTC week would still be last week.
    const start = businessWeekStart(new Date("2026-09-27T21:00:00Z"), DUBAI);
    expect(businessDateString(start, DUBAI)).toBe("2026-09-28");
  });

  it("is its own start when handed a Monday midnight", () => {
    const monday = businessWeekStart(new Date("2026-09-25T08:00:00Z"), DUBAI);
    expect(businessWeekStart(monday, DUBAI).getTime()).toBe(monday.getTime());
  });
});

describe("businessMonth", () => {
  const DUBAI = "Asia/Dubai";
  const LA = "America/Los_Angeles";

  it("is already October in Dubai while UTC is still on the 30th", () => {
    const late = new Date("2026-09-30T21:00:00Z"); // 01:00 on 1 October in Dubai
    expect(businessMonth(late, 0, DUBAI)).toBe("2026-10");
    expect(businessMonth(late, 0, "UTC")).toBe("2026-09");
  });

  it("is still September in Los Angeles while UTC is on the 1st", () => {
    const late = new Date("2026-09-30T23:30:00-07:00"); // 06:30 on 1 October in UTC
    expect(businessMonth(late, 0, LA)).toBe("2026-09");
    expect(businessMonth(late, 0, "UTC")).toBe("2026-10");
  });

  it("counts months away from the business one, across a year end", () => {
    const newYear = new Date("2026-12-31T21:00:00Z"); // 01:00 on 1 January in Dubai
    expect(businessMonth(newYear, -3, DUBAI)).toBe("2026-10");
    expect(businessMonth(newYear, 3, DUBAI)).toBe("2027-04");
    expect(businessMonth(newYear, -13, DUBAI)).toBe("2025-12");
  });
});

/**
 * What the CSV exports write for an instant. They wrote UTC with a Z, so an
 * enquiry received at 00:31 in London went out dated the day before.
 */
describe("businessIsoString", () => {
  const LONDON = "Europe/London";

  it("writes the business wall clock with the zone's offset on that day", () => {
    expect(businessIsoString(new Date("2026-10-04T23:31:16.020Z"), LONDON)).toBe("2026-10-05T00:31:16+01:00");
    expect(businessIsoString(new Date("2026-01-15T09:00:00Z"), LONDON)).toBe("2026-01-15T09:00:00+00:00");
    // West of Greenwich a 21:00 close is already tomorrow in UTC.
    expect(businessIsoString(new Date("2026-10-07T01:00:00Z"), "America/New_York")).toBe("2026-10-06T21:00:00-04:00");
    // The default zone, which is production's.
    expect(businessIsoString(new Date("2026-10-04T23:31:16.020Z"))).toBe("2026-10-05T03:31:16+04:00");
  });

  it("is the same instant, to the second, for anything that reads ISO back", () => {
    const at = new Date("2026-10-04T23:31:16.020Z");
    expect(new Date(businessIsoString(at, LONDON)).toISOString()).toBe("2026-10-04T23:31:16.000Z");
    expect(parseBusinessInstant(businessIsoString(at, "America/New_York"), "start")?.toISOString()).toBe(
      "2026-10-04T23:31:16.000Z",
    );
  });
});

/**
 * The working hours are the instance's (`BUSINESS_HOURS`), not a constant. The
 * instance that asked runs 09:00 to 20:00; every date below is Dubai (+04),
 * and 2026-07-20 is a Monday.
 */
describe("configured working hours", () => {
  const original = process.env.BUSINESS_HOURS;
  afterEach(() => {
    if (original === undefined) delete process.env.BUSINESS_HOURS;
    else process.env.BUSINESS_HOURS = original;
  });

  /** The Dubai wall clock at an instant, as "YYYY-MM-DD HH:mm". */
  const dubai = (d: Date) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Dubai",
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .format(d)
      .replace(",", "");

  it("keeps the evening inside the day and the close outside it", () => {
    process.env.BUSINESS_HOURS = "09:00-20:00";
    expect(isWithinBusinessHours(new Date("2026-07-20T15:30:00Z"))).toBe(true); // 19:30
    expect(isWithinBusinessHours(new Date("2026-07-20T15:59:00Z"))).toBe(true); // 19:59
    expect(isWithinBusinessHours(new Date("2026-07-20T16:00:00Z"))).toBe(false); // 20:00
    expect(isWithinBusinessHours(new Date("2026-07-20T04:59:00Z"))).toBe(false); // 08:59
  });

  it("never opens a send window at or after the close", () => {
    process.env.BUSINESS_HOURS = "09:00-20:00";
    // Every half hour of a whole week, weekend included.
    for (let t = Date.parse("2026-07-19T20:00:00Z"); t < Date.parse("2026-07-26T20:00:00Z"); t += 30 * 60_000) {
      const when = nextSendWindow(new Date(t));
      const clock = dubai(when).slice(11);
      expect(clock >= "09:00" && clock < "20:00", `${new Date(t).toISOString()} -> ${dubai(when)}`).toBe(true);
      expect(isWithinBusinessHours(when)).toBe(true);
      expect(when.getTime()).toBeGreaterThanOrEqual(t);
    }
    // At the close itself: tomorrow's opening, not a minute of today.
    expect(dubai(nextSendWindow(new Date("2026-07-20T16:00:00Z")))).toBe("2026-07-21 09:00");
    // The last half hour is still today's.
    expect(nextSendWindow(new Date("2026-07-20T15:30:00Z")).toISOString()).toBe("2026-07-20T15:30:00.000Z");
  });

  it("puts the first-response SLA at the configured close", () => {
    process.env.BUSINESS_HOURS = "09:00-20:00";
    expect(dubai(firstResponseDueAt(new Date("2026-07-20T09:00:00Z")))).toBe("2026-07-21 20:00"); // Mon -> Tue
    expect(dubai(firstResponseDueAt(new Date("2026-07-24T10:00:00Z")))).toBe("2026-07-27 20:00"); // Fri -> Mon
  });

  it("closes the business day `now` belongs to", () => {
    process.env.BUSINESS_HOURS = "09:00-20:00";
    expect(dubai(closeOfBusiness(new Date("2026-07-20T15:10:00Z")))).toBe("2026-07-20 20:00"); // Mon 19:10
    expect(dubai(closeOfBusiness(new Date("2026-07-20T16:30:00Z")))).toBe("2026-07-21 20:00"); // Mon 20:30
    expect(dubai(closeOfBusiness(new Date("2026-07-24T16:30:00Z")))).toBe("2026-07-27 20:00"); // Fri 20:30
    // Before the opening it is still today's day, and at the close itself too.
    expect(dubai(closeOfBusiness(new Date("2026-07-20T03:00:00Z")))).toBe("2026-07-20 20:00"); // Mon 07:00
    expect(dubai(closeOfBusiness(new Date("2026-07-20T16:00:00Z")))).toBe("2026-07-20 20:00"); // Mon 20:00
    expect(dubai(closeOfBusiness(new Date("2026-07-25T06:00:00Z")))).toBe("2026-07-27 20:00"); // Sat
  });

  it("counts to the minute", () => {
    process.env.BUSINESS_HOURS = "08:30-17:45";
    expect(isWithinBusinessHours(new Date("2026-07-20T04:29:00Z"))).toBe(false); // 08:29
    expect(isWithinBusinessHours(new Date("2026-07-20T04:30:00Z"))).toBe(true); // 08:30
    expect(isWithinBusinessHours(new Date("2026-07-20T13:44:00Z"))).toBe(true); // 17:44
    expect(isWithinBusinessHours(new Date("2026-07-20T13:45:00Z"))).toBe(false); // 17:45
    expect(dubai(nextSendWindow(new Date("2026-07-20T03:00:00Z")))).toBe("2026-07-20 08:30");
    expect(dubai(firstResponseDueAt(new Date("2026-07-20T09:00:00Z")))).toBe("2026-07-21 17:45");
    expect(dubai(closeOfBusiness(new Date("2026-07-20T13:50:00Z")))).toBe("2026-07-21 17:45");
  });

  it("is 09:00-18:00 when unset, so an instance that never sets it moves nothing", () => {
    delete process.env.BUSINESS_HOURS;
    expect(isWithinBusinessHours(new Date("2026-07-20T13:59:00Z"))).toBe(true); // 17:59
    expect(isWithinBusinessHours(new Date("2026-07-20T14:00:00Z"))).toBe(false); // 18:00
    expect(dubai(closeOfBusiness(new Date("2026-07-20T13:10:00Z")))).toBe("2026-07-20 18:00");
    expect(dubai(firstResponseDueAt(new Date("2026-07-20T09:00:00Z")))).toBe("2026-07-21 18:00");
    expect(dubai(nextSendWindow(new Date("2026-07-20T14:00:00Z")))).toBe("2026-07-21 09:00");
  });

  it("falls back rather than throwing on a malformed value", () => {
    // The schema refuses it at boot; a value that gets past that must still
    // never be able to take a page down.
    process.env.BUSINESS_HOURS = "9-18";
    expect(isWithinBusinessHours(new Date("2026-07-20T13:59:00Z"))).toBe(true);
    expect(dubai(closeOfBusiness(new Date("2026-07-20T13:10:00Z")))).toBe("2026-07-20 18:00");
  });

  it("sends the morning digest an hour before the day starts, and never the day before", () => {
    // Production's 09:00-20:00 and the 09:00-18:00 default both stay at 08:00.
    process.env.BUSINESS_HOURS = "09:00-20:00";
    expect(morningDigestClock()).toBe("08:00");
    delete process.env.BUSINESS_HOURS;
    expect(morningDigestClock()).toBe("08:00");
    process.env.BUSINESS_HOURS = "07:00-15:00";
    expect(morningDigestClock()).toBe("06:00");
    process.env.BUSINESS_HOURS = "08:30-17:45";
    expect(morningDigestClock()).toBe("07:30");
    process.env.BUSINESS_HOURS = "00:30-08:00";
    expect(morningDigestClock()).toBe("00:00");
  });

  // A source check: the worker's entry point starts its loops on import.
  it("is when the worker schedules the digest", () => {
    const worker = readFileSync(path.join(process.cwd(), "src/worker/index.ts"), "utf8");
    expect(worker).toMatch(/"task\.digest",[\s\S]{0,120}businessWallClock\(dateStr, morningDigestClock\(\)\)/);
  });
});

/**
 * Public holidays (`BUSINESS_HOLIDAYS`) are closed like a Saturday, on the
 * business calendar. Are the UAE's National Day holiday,
 * a Wednesday and a Thursday; every instant below is Dubai's (+04), with the
 * default 09:00-18:00 hours. The rest of this file runs with the variable unset,
 * which is what pins every other instance's behaviour to what it was.
 */
describe("public holidays", () => {
  const original = process.env.BUSINESS_HOLIDAYS;
  beforeEach(() => {
    process.env.BUSINESS_HOLIDAYS = "2026-12-02,2026-12-03";
  });
  afterEach(() => {
    if (original === undefined) delete process.env.BUSINESS_HOLIDAYS;
    else process.env.BUSINESS_HOLIDAYS = original;
  });

  const tuesday = new Date("2026-12-01T06:00:00Z"); // 10:00 Dubai, the day before

  it("closes the day on the business calendar, not UTC's", () => {
    expect(isBusinessDay(new Date("2026-12-02T08:00:00Z"))).toBe(false);
    expect(isBusinessDay(new Date("2026-12-04T08:00:00Z"))).toBe(true); // Friday
    // 21:00Z on the 1st is already 01:00 on the 2nd in Dubai; 19:00Z is 23:00 on the 1st.
    expect(isBusinessDay(new Date("2026-12-01T21:00:00Z"))).toBe(false);
    expect(isBusinessDay(new Date("2026-12-01T19:00:00Z"))).toBe(true);
  });

  it("moves every deadline past the holidays", () => {
    // Due at the next business day's close: Friday 18:00 Dubai, not Wednesday's.
    expect(firstResponseDueAt(tuesday).toISOString()).toBe("2026-12-04T14:00:00.000Z");
    // A missed call on the holiday itself is due at the next working close.
    expect(closeOfBusiness(new Date("2026-12-02T07:00:00Z")).toISOString()).toBe("2026-12-04T14:00:00.000Z");
    expect(addBusinessDays(tuesday, 1).toISOString()).toBe("2026-12-04T06:00:00.000Z");
    expect(closeOfBusinessIn(1, tuesday).toISOString()).toBe("2026-12-04T14:00:00.000Z");
  });

  it("holds sends and the working-hours pop-ups until the next opening", () => {
    expect(isWithinBusinessHours(new Date("2026-12-02T08:00:00Z"))).toBe(false); // 12:00 on the holiday
    expect(nextSendWindow(new Date("2026-12-02T04:00:00Z")).toISOString()).toBe("2026-12-04T05:00:00.000Z"); // Fri 09:00
  });

  it("treats a value the boot would refuse as no holidays, without throwing", () => {
    process.env.BUSINESS_HOLIDAYS = "2026-12-02,soon";
    expect(isBusinessDay(new Date("2026-12-02T08:00:00Z"))).toBe(true);
    expect(firstResponseDueAt(tuesday).toISOString()).toBe("2026-12-02T14:00:00.000Z");
  });
});

/**
 * A time typed over MCP is read the way the screens read one: an offset is
 * honoured, anything without one is the business clock's. `new Date(s)` read
 * "2026-10-02" as UTC midnight: 20:00 the day before in New York.
 */
describe("parseBusinessInstant", () => {
  const NY = "America/New_York"; // UTC-4 in October

  it("honours an explicit offset", () => {
    expect(parseBusinessInstant("2026-10-02T09:00:00Z", "close", NY)?.toISOString()).toBe("2026-10-02T09:00:00.000Z");
    expect(parseBusinessInstant("2026-10-02T09:00+02:00", "close", NY)?.toISOString()).toBe("2026-10-02T07:00:00.000Z");
  });

  it("reads a time with no offset on the business clock", () => {
    expect(parseBusinessInstant("2026-10-02T09:00", "close", NY)?.toISOString()).toBe("2026-10-02T13:00:00.000Z");
    expect(parseBusinessInstant("2026-10-02 09:00:00", "start", NY)?.toISOString()).toBe("2026-10-02T13:00:00.000Z");
  });

  it("reads a bare date as that business day's start, end or close", () => {
    expect(parseBusinessInstant("2026-10-02", "start", NY)?.toISOString()).toBe("2026-10-02T04:00:00.000Z");
    expect(parseBusinessInstant("2026-10-02", "end", NY)?.toISOString()).toBe("2026-10-03T03:59:59.999Z");
    // Close of business at the default 18:00.
    expect(parseBusinessInstant("2026-10-02", "close", NY)?.toISOString()).toBe("2026-10-02T22:00:00.000Z");
  });

  it("is undefined for anything else", () => {
    expect(parseBusinessInstant("Friday", "close", NY)).toBeUndefined();
    expect(parseBusinessInstant("2026-13-40", "start", NY)).toBeUndefined();
    expect(parseBusinessInstant("2026-02-30", "close", NY)).toBeUndefined();
    expect(parseBusinessInstant("2026-10-02T25:00", "close", NY)).toBeUndefined();
    expect(parseBusinessInstant("2026-02-30T09:00:00Z", "close", NY)).toBeUndefined();
  });
});

describe("closeOfBusinessIn", () => {
  it("lands at close of business, whatever the hour it was raised", () => {
    // Monday 22:00 in Dubai (18:00Z): one business day later is Tuesday at
    // 18:00 there, not Tuesday at 22:00.
    expect(closeOfBusinessIn(1, new Date("2026-07-20T18:00:00Z")).toISOString()).toBe("2026-07-21T14:00:00.000Z");
    // Friday 10:00 Dubai: over the weekend to Monday's close.
    expect(closeOfBusinessIn(1, new Date("2026-07-24T06:00:00Z")).toISOString()).toBe("2026-07-27T14:00:00.000Z");
  });
});

/**
 * The working week is the workspace's (Corwin, Decision 8): a Sunday to
 * Thursday team stores business_week "0,1,2,3,4", and every helper reads it.
 * The box's BUSINESS_WEEK still wins. 2026-07-23 is a Thursday, Dubai UTC+04.
 */
describe("a Sunday to Thursday week", () => {
  const original = process.env.BUSINESS_WEEK;
  beforeEach(() => {
    delete process.env.BUSINESS_WEEK;
    rememberStoredCalendar("BUSINESS_WEEK", "0,1,2,3,4");
  });
  afterEach(() => {
    rememberStoredCalendar("BUSINESS_WEEK", undefined);
    if (original === undefined) delete process.env.BUSINESS_WEEK;
    else process.env.BUSINESS_WEEK = original;
  });

  it("works Sunday and rests Friday and Saturday", () => {
    expect(isBusinessDay(new Date("2026-07-26T10:00:00Z"))).toBe(true); // Sun
    expect(isBusinessDay(new Date("2026-07-24T10:00:00Z"))).toBe(false); // Fri
    expect(isBusinessDay(new Date("2026-07-25T10:00:00Z"))).toBe(false); // Sat
  });

  it("dates a Thursday lead's first response to Sunday's close", () => {
    expect(firstResponseDueAt(new Date("2026-07-23T10:00:00Z")).toISOString()).toBe("2026-07-26T14:00:00.000Z");
    expect(firstResponseDueAt(new Date("2026-07-22T10:00:00Z")).toISOString()).toBe("2026-07-23T14:00:00.000Z"); // Wed → Thu
  });

  it("closes Friday's business on Sunday, and Sunday's the same day", () => {
    expect(closeOfBusiness(new Date("2026-07-24T10:00:00Z")).toISOString()).toBe("2026-07-26T14:00:00.000Z");
    expect(closeOfBusiness(new Date("2026-07-26T08:00:00Z")).toISOString()).toBe("2026-07-26T14:00:00.000Z");
  });

  it("holds a Friday send for Sunday's opening, and sends on a Sunday morning", () => {
    expect(nextSendWindow(new Date("2026-07-24T06:00:00Z")).toISOString()).toBe("2026-07-26T05:00:00.000Z");
    const sunday = new Date("2026-07-26T06:00:00Z");
    expect(nextSendWindow(sunday)).toEqual(sunday);
  });

  it("lets the box's BUSINESS_WEEK win over the workspace's", () => {
    process.env.BUSINESS_WEEK = "mon-fri";
    expect(isBusinessDay(new Date("2026-07-24T10:00:00Z"))).toBe(true); // Fri
    expect(isBusinessDay(new Date("2026-07-26T10:00:00Z"))).toBe(false); // Sun
  });

  it("reads days by number, name or range, and refuses anything else", () => {
    expect(parseBusinessWeek("sun-thu")).toEqual([0, 1, 2, 3, 4]);
    expect(parseBusinessWeek("Monday, tue wed,thu, fri")).toEqual([1, 2, 3, 4, 5]);
    expect(parseBusinessWeek("fri-mon")).toEqual([0, 1, 5, 6]);
    expect(parseBusinessWeek("1,2,3,4,5")).toEqual([1, 2, 3, 4, 5]);
    for (const bad of ["", "7", "funday", "mo", "mon-", "mon-tue-wed"]) expect(parseBusinessWeek(bad)).toBeNull();
  });
});

describe("agreedAt: when a meeting was agreed", () => {
  const DUBAI = "Asia/Dubai";
  // 10:10 UTC is 14:10 in Dubai: Bastian booked Ingrid after two calls that morning.
  const now = new Date("2026-10-27T10:10:00Z");

  it("reads today's bare date as now, so the calls that booked it stay before it", () => {
    expect(agreedAt("2026-10-27", now, DUBAI)).toEqual(now);
  });

  it("reads an earlier bare date as that business day's last instant", () => {
    expect(agreedAt("2026-10-25", now, DUBAI)?.toISOString()).toBe("2026-10-25T19:59:59.999Z");
  });

  it("keeps a time when one is given, and a later date for the caller to refuse", () => {
    expect(agreedAt("2026-10-27T09:00", now, DUBAI)?.toISOString()).toBe("2026-10-27T05:00:00.000Z");
    expect(agreedAt("2026-10-29", now, DUBAI)!.getTime()).toBeGreaterThan(now.getTime());
    expect(agreedAt("not a date", now, DUBAI)).toBeUndefined();
  });
});
