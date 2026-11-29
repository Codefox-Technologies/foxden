import { describe, expect, it } from "vitest";
import { guessMapping } from "@/modules/capture/csv";
import { contactUpdateSchema } from "@/modules/contacts/validation";
import { leadRowToInput } from "./import";

// The exact header the sales-agents' list exports use (all five CSVs in
// Downloads/CSVS_CF share it). Job title / LinkedIn / Vertical / Lead source /
// Company size + the HQ + Direct phones used to be dropped on lead import.
const HEADER = [
  "Name",
  "Job title",
  "Company",
  "Email",
  "Mobile",
  "Direct line",
  "HQ / switchboard",
  "LinkedIn URL",
  "Lead source",
  "Company size",
  "Vertical",
  "Received",
];

describe("CSV lead import — column mapping", () => {
  it("maps every column in the agents' list export (nothing collapses to skip by mistake)", () => {
    expect(guessMapping(HEADER)).toEqual([
      "fullName",
      "jobTitle",
      "companyName",
      "email",
      "phone",
      "directPhone",
      "hqPhone",
      "linkedinUrl",
      "leadSource",
      "companySize",
      "vertical",
      "skip",
    ]);
  });

  it("'Company size' does not collapse onto the company-name slot", () => {
    // Regression: /company/ used to swallow "Company size" before it could match.
    expect(guessMapping(["Company", "Company size"])).toEqual(["companyName", "companySize"]);
  });

  it("extracts the fields that were previously dropped", () => {
    const mapping = guessMapping(HEADER);
    const row = [
      "Ada Lovelace",
      "Head of Engineering",
      "Analytical Engines",
      "ada@example.com",
      "0555 12 34 56",
      "04 123 4568",
      "04 123 4567",
      "https://www.linkedin.com/in/ada",
      "ZoomInfo",
      "SME (20–49)",
      "AI Sales Automation",
      "2025-01-01",
    ];
    const parsed = leadRowToInput(row, mapping);
    expect("error" in parsed).toBe(false);
    if ("error" in parsed) return;
    expect(parsed).toMatchObject({
      firstName: "Ada",
      lastName: "Lovelace",
      jobTitle: "Head of Engineering",
      linkedinUrl: "https://www.linkedin.com/in/ada",
      vertical: "AI Sales Automation",
      leadSource: "ZoomInfo",
      companySize: "SME (20–49)",
      directPhone: "04 123 4568",
      hqPhone: "04 123 4567",
      companyName: "Analytical Engines",
      email: "ada@example.com",
      phone: "0555 12 34 56",
    });
  });

  it("caps long cells so the imported lead can still be saved from its edit modal", () => {
    // Bastian's lists carry vendor free text and the occasional essay of a job
    // title. Nothing re-parsed a row on the way in, so an over-long value landed
    // in the column and then failed `contactUpdateSchema` every time a rep opened
    // the Edit modal — the lead could only be repaired in SQL.
    const mapping = guessMapping([
      "Name",
      "Email",
      "Job title",
      "Lead source",
      "Company size",
      "Region",
    ]);
    const parsed = leadRowToInput(
      [
        "Ada Lovelace",
        "ada@example.com",
        "T".repeat(180),
        "S".repeat(200),
        "SME".padEnd(90, "x"),
        "R".repeat(300),
      ],
      mapping,
    );
    expect("error" in parsed).toBe(false);
    if ("error" in parsed) return;
    expect(parsed.jobTitle).toHaveLength(120);
    expect(parsed.leadSource).toHaveLength(120);
    expect(parsed.companySize).toHaveLength(60);
    expect(parsed.location).toHaveLength(200);
    // The caps are only worth anything if they match what the modal accepts back.
    expect(contactUpdateSchema.safeParse(parsed).success).toBe(true);
  });
});
