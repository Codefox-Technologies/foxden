import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseCsv } from "@/modules/capture/csv";
import { partnersToCsv } from "./export";
import { partnerColumns } from "./import";

/**
 * The header mapping, checked against the CSV this app hands the user.
 *
 * `public/partners-example.csv` is downloadable from the import screen and is
 * the shape every customer file is copied from, so it is the one input the
 * mapping has to survive — and it did not: `nature` matched `/partnership/` and
 * therefore matched "Partnership name" at column 0, eight columns before the
 * real "Nature".
 */
const EXAMPLE = path.join(process.cwd(), "public/partners-example.csv");

function exampleHeaders(): string[] {
  return (readFileSync(EXAMPLE, "utf8").split("\n")[0] ?? "").split(",").map((h) => h.trim());
}

describe("partnerColumns, against the example CSV we ship", () => {
  const headers = exampleHeaders();

  it("the example file still has the headers this test is about", () => {
    // The whole row, not the two columns the bug was about. Pinning a subset
    // lets the other six be renamed away while every assertion below keeps
    // passing on -1 === -1 — a mapping test that proves nothing is worse than
    // no mapping test.
    expect(headers).toEqual([
      "Partnership name",
      "Kind",
      "Name",
      "Job title",
      "Company",
      "Email",
      "Mobile",
      "Commission %",
      "Nature",
      "Region",
      "Start date",
      "Payment reference",
      "Payment notes",
    ]);
  });

  it("maps every partnership field to its own column", () => {
    const h = headers;
    expect(partnerColumns(h)).toEqual({
      name: h.indexOf("Partnership name"),
      kind: h.indexOf("Kind"),
      commission: h.indexOf("Commission %"),
      nature: h.indexOf("Nature"),
      region: h.indexOf("Region"),
      startDate: h.indexOf("Start date"),
      paymentRef: h.indexOf("Payment reference"),
      paymentNotes: h.indexOf("Payment notes"),
    });
  });

  it("nature never swallows the partnership name", () => {
    // The whole bug in one line: two distinct fields resolving to one column.
    const cols = partnerColumns(headers);
    expect(cols.nature).not.toBe(cols.name);
  });

  it("still accepts the header spellings a customer file uses", () => {
    // The patterns stay loose on purpose. Anchoring `nature` to an exact list
    // would have fixed our own example file by breaking every customer file
    // that words the header differently — so the collision is resolved by
    // excluding the name column instead, and all of these still land.
    const cols = partnerColumns([
      "partner_name",
      "partner type",
      "commission",
      "description",
      "country",
      "start_date",
      "payment_ref",
      "payment_notes",
    ]);
    expect(cols).toEqual({
      name: 0,
      kind: 1,
      commission: 2,
      nature: 3,
      region: 4,
      startDate: 5,
      paymentRef: 6,
      paymentNotes: 7,
    });
  });

  it("reports -1 for a field the file does not have", () => {
    expect(partnerColumns(["Name", "Email"]).nature).toBe(-1);
  });

  it("takes 'Partnership nature' as the nature, not as a second name", () => {
    // The spelling an exact-match pattern would have silently dropped.
    const cols = partnerColumns(["Partner name", "Partnership nature", "Region"]);
    expect(cols.name).toBe(0);
    expect(cols.nature).toBe(1);
  });

  it("finds nature even when the file has no name column to exclude", () => {
    expect(partnerColumns(["Nature of partnership", "Region"]).nature).toBe(0);
  });
});

/**
 * The other file every customer edits is the one WE hand them: export partners,
 * fix a few rows in Excel, re-import. The export headed the partnership name
 * "Partner", which `name` does not match, so `commitPartnersImport` fell through
 * to the company name and every added row came back named after its company —
 * reported as a clean success, with all twelve other columns intact to hide it.
 */
describe("partnerColumns, against the header row our own export writes", () => {
  const headers = parseCsv(partnersToCsv([]))[0] ?? [];

  it("maps every partnership field to its own column", () => {
    const cols = partnerColumns(headers);
    expect(cols).toEqual({
      name: headers.indexOf("Partnership name"),
      kind: headers.indexOf("Kind"),
      commission: headers.indexOf("Commission %"),
      nature: headers.indexOf("Nature of partnership"),
      region: headers.indexOf("Region"),
      startDate: headers.indexOf("Start date"),
      paymentRef: headers.indexOf("Payment reference"),
      paymentNotes: headers.indexOf("Payment notes"),
    });
    // Without this, a renamed export header makes the assertion above pass on
    // -1 === -1 while the round trip is broken again.
    expect(Object.values(cols).filter((i) => i < 0)).toEqual([]);
  });
});
