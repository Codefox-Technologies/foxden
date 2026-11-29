import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { businessWallClock } from "@/common/business-days";
import { ReportError } from "./errors";

// The engine module opens the reports pool's client lazily, but loading it
// reads the environment; nothing here connects.
process.env.DATABASE_URL ??= "postgres://test:test@localhost:5432/test";
process.env.APP_SECRET ??= "test-secret-0123456789abcdef0123456789abcdef";
// No telephony, read once with the rest of the environment: the call type is
// offered only where calls exist.
delete process.env.CLOUDTALK_WEBHOOK_TOKEN;
delete process.env.CLOUDTALK_API_KEY_ID;
const savedZone = process.env.BUSINESS_TIMEZONE;

let engine: typeof import("./aggregate");
beforeAll(async () => {
  process.env.BUSINESS_TIMEZONE = "Asia/Dubai";
  engine = await import("./aggregate");
});
afterAll(() => {
  if (savedZone === undefined) delete process.env.BUSINESS_TIMEZONE;
  else process.env.BUSINESS_TIMEZONE = savedZone;
});

const range = (preset: string) => ({ field: "createdAt", preset }) as never;

describe("a report period", () => {
  // Bastian's acceptance test for the dashboard: "Last month".
  it("runs last month from 1 Sep 00:00 to 1 Oct 00:00 on the business clock", () => {
    const window = engine.periodWindow(range("last_month"), new Date("2026-10-05T08:00:00Z"), 1);
    expect(window).toEqual({ from: "2026-09-01", to: "2026-10-01" });
    // Midnight in Dubai is 20:00 the evening before in UTC.
    expect(businessWallClock(window!.from, "00:00").toISOString()).toBe("2026-08-31T20:00:00.000Z");
    expect(businessWallClock(window!.to, "00:00").toISOString()).toBe("2026-09-30T20:00:00.000Z");
  });

  // 21:00 UTC on 30 September is already 1 October in Dubai: the UTC clock
  // would still call this September.
  it("reads today off the business clock, not the server's", () => {
    const now = new Date("2026-09-30T21:00:00Z");
    expect(engine.periodWindow(range("this_month"), now, 1)).toEqual({ from: "2026-10-01", to: "2026-11-01" });
    expect(engine.periodWindow(range("today"), now, 1)).toEqual({ from: "2026-10-01", to: "2026-10-02" });
  });

  it("starts a week on Monday, even late on a Sunday in UTC", () => {
    // Sunday 21:30 UTC is Monday 01:30 in Dubai.
    const now = new Date("2026-10-04T21:30:00Z");
    expect(engine.periodWindow(range("this_week"), now, 1)).toEqual({ from: "2026-10-05", to: "2026-10-12" });
    expect(engine.periodWindow(range("last_week"), now, 1)).toEqual({ from: "2026-09-28", to: "2026-10-05" });
  });

  it("counts quarters and years from an April financial year", () => {
    const october = new Date("2026-10-05T08:00:00Z");
    expect(engine.periodWindow(range("this_quarter"), october, 4)).toEqual({ from: "2026-10-01", to: "2027-01-01" });
    expect(engine.periodWindow(range("last_quarter"), october, 4)).toEqual({ from: "2026-07-01", to: "2026-10-01" });
    expect(engine.periodWindow(range("this_year"), october, 4)).toEqual({ from: "2026-04-01", to: "2027-04-01" });
    expect(engine.periodWindow(range("last_year"), october, 4)).toEqual({ from: "2025-04-01", to: "2026-04-01" });
    // February is still the year that began last April.
    const february = new Date("2026-02-10T08:00:00Z");
    expect(engine.periodWindow(range("this_year"), february, 4)).toEqual({ from: "2025-04-01", to: "2026-04-01" });
    expect(engine.periodWindow(range("this_quarter"), february, 4)).toEqual({ from: "2026-01-01", to: "2026-04-01" });
    // A year from February has quarters that start in February, May, August and November.
    expect(engine.periodWindow(range("this_quarter"), new Date("2026-01-15T08:00:00Z"), 2)).toEqual({
      from: "2025-11-01",
      to: "2026-02-01",
    });
  });

  it("runs the last N days from midnight N days back through today, and two days with both counted", () => {
    const now = new Date("2026-10-05T08:00:00Z");
    expect(engine.periodWindow(range("last_30_days"), now, 1)).toEqual({ from: "2026-09-05", to: "2026-10-06" });
    expect(
      engine.periodWindow({ field: "createdAt", from: "2026-09-01", to: "2026-09-30" } as never, now, 1),
    ).toEqual({ from: "2026-09-01", to: "2026-10-01" });
    expect(engine.periodWindow(range("all_time"), now, 1)).toBeNull();
    expect(engine.periodWindow(undefined, now, 1)).toBeNull();
  });
});

describe("a series bucket", () => {
  it("puts a day in its financial quarter and year, as the SQL's shifted date_trunc does", () => {
    // Quarters from February: November to January.
    expect(engine.bucketStart("2026-01-15", "quarter", 2)).toBe("2025-11-01");
    expect(engine.bucketLabel("2025-11-01", "quarter", 2)).toBe("Nov 2025–Jan 2026");
    // From April the quarters are the calendar's; the year is not.
    expect(engine.bucketStart("2026-03-31", "quarter", 4)).toBe("2026-01-01");
    expect(engine.bucketLabel("2026-01-01", "quarter", 4)).toBe("Jan–Mar 2026");
    expect(engine.bucketStart("2026-03-31", "year", 4)).toBe("2025-04-01");
    expect(engine.bucketStart("2026-04-01", "year", 4)).toBe("2026-04-01");
    expect(engine.bucketLabel("2025-04-01", "year", 4)).toBe("Apr 2025–Mar 2026");
    expect(engine.bucketLabel("2026-01-01", "year", 1)).toBe("2026");
  });

  it("puts a Sunday in the week that began the Monday before", () => {
    expect(engine.bucketStart("2026-10-04", "week", 1)).toBe("2026-09-28");
    expect(engine.bucketStart("2026-10-05", "week", 1)).toBe("2026-10-05");
    expect(engine.bucketLabel("2026-09-28", "week", 1)).toBe("Week of 28 Sep 2026");
    expect(engine.bucketLabel("2026-10-05", "day", 1)).toBe("5 Oct 2026");
    expect(engine.bucketLabel("2026-10-01", "month", 1)).toBe("Oct 2026");
  });
});

describe("a report the pool stopped", () => {
  // getSettings reads one table; empty, every setting is its default.
  const settingsDb = { select: () => ({ from: async () => [] }) } as never;

  it("says it took too long instead of failing like a crash", async () => {
    // What drizzle throws when Postgres cancels on statement_timeout.
    const cancelled = Object.assign(new Error("Failed query: SELECT …"), {
      cause: Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }),
    });
    const conn = { execute: async () => Promise.reject(cancelled) } as never;
    await expect(engine.runReport(settingsDb, { object: "lead" }, {}, conn)).rejects.toThrow(
      "This report took longer than five seconds and was stopped: narrow its period or its filters.",
    );
    // Anything else is not the engine's to word, and is passed on as it came.
    const broken = { execute: async () => Promise.reject(new Error("connection reset")) } as never;
    await expect(engine.runReport(settingsDb, { object: "lead" }, {}, broken)).rejects.toThrow("connection reset");
  });
});

describe("a day at the calendar's end", () => {
  const settingsDb = { select: () => ({ from: async () => [] }) } as never;
  const counted = { execute: async () => [{ v: "0" }] } as never;

  // The day after 9999-12-31 has a five-digit year, which no period maths can
  // write back: it was a RangeError, which an agent reads as "Tool run_report failed."
  it("is refused by the path that sent it, not failed like a crash", async () => {
    const run = engine.runReport(settingsDb, { object: "lead", filters: [{ field: "createdAt", op: "lte", value: "9999-12-31" }] }, {}, counted);
    await expect(run).rejects.toBeInstanceOf(ReportError);
    await expect(run).rejects.toThrow(/^filters\.0\.value: /);
  });
});

describe("the call record type", () => {
  /** A database whose settings are all defaults and whose calls table holds `found`. */
  const holding = (found: boolean) =>
    ({ select: () => ({ from: async () => [] }), execute: async () => [{ found }] }) as never;
  const counted = { execute: async () => [{ v: "2" }] } as never;

  it("is offered where calls exist, and refused by name where there are none and no telephony", async () => {
    await expect(engine.runReport(holding(false), { object: "call" }, {}, counted)).rejects.toMatchObject({
      message: "object: this instance has no calls to report on.",
      unavailable: "call",
    });
    await expect(engine.runReport(holding(true), { object: "call" }, {}, counted)).resolves.toEqual({ kind: "metric", value: 2 });
  });
});

describe("groups tied on value and label", () => {
  const settingsDb = { select: () => ({ from: async () => [] }) } as never;
  /** Two owners with one name and as many deals, in the order Postgres happened to hand them back. */
  const returning = (order: string[]) => {
    let call = 0;
    return {
      execute: async () =>
        call++ === 0 ? order.map((k) => ({ k, v: "2" })) : order.map((id) => ({ id, name: "Same Name" })),
    } as never;
  };

  // Other's click-through ranks the groups again in a second query, which may
  // come back in another order: only the key keeps the same group in the row.
  it("keep the same group in the row whatever order the database returns them in", async () => {
    const query = { object: "deal", groupBy: { field: "ownerId" }, limit: 1 };
    const kept = async (order: string[]) => {
      const result = await engine.runReport(settingsDb, query, {}, returning(order));
      return result.kind === "groups" ? result.rows.map((r) => r.key) : [];
    };
    expect(await kept(["usr_b", "usr_a"])).toEqual(["usr_a"]);
    expect(await kept(["usr_a", "usr_b"])).toEqual(["usr_a"]);
  });
});

describe("a contains filter", () => {
  // "50%" is a value people type; unescaped it would match every 50-anything.
  it("matches its own %, _ and backslash as text", () => {
    expect(engine.likePattern("50% off")).toBe("%50\\% off%");
    expect(engine.likePattern("a_b")).toBe("%a\\_b%");
    expect(engine.likePattern("c:\\x")).toBe("%c:\\\\x%");
  });
});
