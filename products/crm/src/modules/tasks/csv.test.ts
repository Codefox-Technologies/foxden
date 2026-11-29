import { describe, expect, it } from "vitest";
import type { DbOrTx } from "@/db/client";
import { guessTaskMapping, planTaskRow } from "./csv";

describe("guessTaskMapping", () => {
  it("maps the Tasks export's headings straight back", () => {
    expect(guessTaskMapping(["Title", "Contact", "Deal", "Owner", "Due", "SLA", "Status", "Kind", "Company", "Done on"])).toEqual([
      "title", "contactName", "dealTitle", "owner", "dueAt", "skip", "status", "kind", "companyName", "doneOn",
    ]);
  });
  it("reads the usual spreadsheet words", () => {
    expect(guessTaskMapping(["Task", "Description", "Due date", "Assigned to", "Type", "Completed at", "Email"])).toEqual([
      "title", "body", "dueAt", "owner", "kind", "doneOn", "contactEmail",
    ]);
  });
});

describe("planTaskRow", () => {
  // A row that names no record never reaches the database.
  const db = {} as DbOrTx;
  const people = [
    { id: "usr_a", name: "Sam Rep", email: "sam@example.test", disabledAt: null },
    { id: "usr_b", name: "Lee Gone", email: "lee@example.test", disabledAt: new Date("2026-01-01") },
  ];
  const columns = guessTaskMapping(["Title", "Due", "Owner", "Kind", "Status", "Done on"]);
  const now = new Date("2026-11-04T08:00:00Z");
  const plan = (cells: string[]) => planTaskRow(db, people, cells, columns, "usr_me", now);

  it("makes an open task the importer's when it names nobody, and a done one dated its day", async () => {
    expect(await plan(["Call", "", "", "", "", ""])).toMatchObject({ plan: { ownerId: "usr_me", doneAt: null, kind: null, dealId: null } });
    const done = await plan(["Call", "", "sam rep", "CALL", "", "2026-03-19"]);
    expect(done).toMatchObject({ plan: { ownerId: "usr_a", kind: "call" } });
    expect("plan" in done && done.plan.doneAt?.toISOString().slice(0, 10)).toBe("2026-03-19");
    expect(await plan(["Call", "", "", "", "done", ""])).toMatchObject({ plan: { doneAt: now } });
    expect(await plan(["Call", "", "", "", "overdue", ""])).toMatchObject({ plan: { doneAt: null } });
  });

  it("refuses what it cannot read, saying what it takes", async () => {
    expect(await plan(["", "", "", "", "", ""])).toMatchObject({ problem: expect.stringContaining("No title") });
    expect(await plan(["Call", "Friday", "", "", "", ""])).toMatchObject({ problem: expect.stringContaining("is not a date") });
    expect(await plan(["Call", "", "Lee Gone", "", "", ""])).toMatchObject({ problem: expect.stringContaining("Nobody active") });
    expect(await plan(["Call", "", "", "meeting", "", ""])).toMatchObject({ problem: "Kind “meeting” is call, email or blank" });
    expect(await plan(["Call", "", "", "", "maybe", ""])).toMatchObject({ problem: "Status “maybe” is open or done" });
    expect(await plan(["Call", "", "", "", "done", "2027-01-01"])).toMatchObject({ problem: expect.stringContaining("in the future") });
  });
});
