import { describe, expect, it } from "vitest";
import { OBJECT_KEYS } from "@/modules/data-model/catalog";
import { ReportError } from "./errors";
import { parseReportQuery, parseReportRecords, REPORT_OBJECTS } from "./report-query";

/**
 * A query comes from a widget saved months ago or from an agent's first try,
 * so a refusal has to say which part to change: the path, then why.
 */
function refusal(run: () => unknown): string {
  try {
    run();
  } catch (err) {
    expect(err).toBeInstanceOf(ReportError);
    return (err as Error).message;
  }
  throw new Error("expected a refusal");
}

describe("a report query", () => {
  it("counts when it names no measure", () => {
    expect(parseReportQuery({ object: "lead" })).toEqual({ object: "lead", measure: { fn: "count" } });
  });

  it("names the path of what it refuses", () => {
    expect(refusal(() => parseReportQuery({ object: "invoice" }))).toMatch(/^object: Invalid enum value/);
    expect(refusal(() => parseReportQuery({ object: "deal", measure: { fn: "sum" } }))).toBe("measure.field: Required");
    expect(
      refusal(() => parseReportQuery({ object: "lead", filters: [{ field: "status", op: "near", value: "new" }] })),
    ).toMatch(/^filters\.0\.op: Invalid discriminator value/);
    expect(
      refusal(() =>
        parseReportQuery({
          object: "lead",
          filters: [
            { field: "status", op: "is", value: "new" },
            { field: "status", op: "is_any_of", value: [] },
          ],
        }),
      ),
    ).toMatch(/^filters\.1\.value: /);
    expect(
      refusal(() => parseReportQuery({ object: "lead", filters: [{ field: "createdAt", op: "between", value: ["2026-01-01"] }] })),
    ).toMatch(/^filters\.0\.value/);
    expect(refusal(() => parseReportQuery({ object: "lead", limit: 51 }))).toMatch(/^limit: /);
    expect(refusal(() => parseReportQuery({ object: "lead", groupBy: { field: "createdAt", bucket: "hour" } }))).toMatch(
      /^groupBy\.bucket: /,
    );
    // A misspelt key is a mistake to point at, not something to ignore.
    expect(refusal(() => parseReportQuery({ object: "lead", groupby: { field: "status" } }))).toMatch(
      /^query: Unrecognized key\(s\) in object: 'groupby'/,
    );
  });

  it("takes a preset or two days, never both, and only days the calendar has", () => {
    expect(
      refusal(() =>
        parseReportQuery({ object: "lead", dateRange: { field: "createdAt", preset: "this_month", from: "2026-09-01" } }),
      ),
    ).toMatch(/^dateRange\.from: send a preset, or from and to/);
    expect(refusal(() => parseReportQuery({ object: "lead", dateRange: { field: "createdAt", from: "2026-09-01" } }))).toMatch(
      /^dateRange\.preset: /,
    );
    expect(
      refusal(() => parseReportQuery({ object: "lead", dateRange: { field: "createdAt", from: "2026-02-30", to: "2026-03-02" } })),
    ).toBe("dateRange.from: that date is not on the calendar");
    expect(
      refusal(() => parseReportQuery({ object: "lead", dateRange: { field: "createdAt", from: "2026-09-30", to: "2026-09-01" } })),
    ).toBe("dateRange.to: 2026-09-01 is before 2026-09-30");
    expect(
      refusal(() => parseReportQuery({ object: "lead", dateRange: { field: "createdAt", from: "2026-01-01", to: "9999-12-31" } })),
    ).toBe("dateRange.to: send a year before 9999; for no end, filter with gte instead");
  });

  it("asks for one number's records at a time", () => {
    expect(parseReportRecords({ key: null })).toEqual({ key: null });
    expect(refusal(() => parseReportRecords({ key: "new", bucket: "2026-09-28" }))).toBe("records: name one number: key, other or bucket");
    expect(refusal(() => parseReportRecords({ limit: 500 }))).toMatch(/^records\.limit: /);
  });

  // Mirrored so a builder can import the schema without the database schema.
  it("knows the same record types as the catalogue", () => {
    expect([...REPORT_OBJECTS]).toEqual([...OBJECT_KEYS]);
  });
});
