import { describe, expect, it } from "vitest";
import type { DbOrTx } from "@/db/client";
import { guessNoteMapping, planNoteRow } from "./notes-csv";

describe("guessNoteMapping", () => {
  it("reads the usual headings", () => {
    expect(guessNoteMapping(["Date", "Subject", "Note", "Contact email", "Company", "Opportunity", "Contact", "Owner"])).toEqual([
      "date", "title", "body", "contactEmail", "companyName", "dealTitle", "contactName", "skip",
    ]);
  });
});

describe("planNoteRow", () => {
  // A row that names no record never reaches the database.
  const db = {} as DbOrTx;
  const columns = guessNoteMapping(["Date", "Note"]);
  const now = new Date("2026-11-04T08:00:00Z");

  it("refuses a row with no text, no date, a date it cannot read or one to come, or nothing to hang it on", async () => {
    expect(await planNoteRow(db, ["2026-01-01", ""], columns, now)).toMatchObject({ problem: expect.stringContaining("No note") });
    expect(await planNoteRow(db, ["", "Hello"], columns, now)).toMatchObject({ problem: expect.stringContaining("No date") });
    expect(await planNoteRow(db, ["someday", "Hello"], columns, now)).toMatchObject({ problem: expect.stringContaining("is not a date") });
    expect(await planNoteRow(db, ["2027-01-01", "Hello"], columns, now)).toMatchObject({ problem: expect.stringContaining("in the future") });
    expect(await planNoteRow(db, ["2026-01-01", "Hello"], columns, now)).toMatchObject({ problem: expect.stringContaining("Name what the note is on") });
  });
});
