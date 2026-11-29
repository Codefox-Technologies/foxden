import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizePhone } from "@/common/normalize";
import { PHONE_REGIONS } from "@/config/env";
import { contactUpdateSchema } from "@/modules/contacts/validation";
import { guessMapping, MAX_CSV_BYTES, parseCsv, rowToContactInput } from "./csv";

describe("parseCsv size cap", () => {
  it("rejects text over the byte cap instead of allocating it", () => {
    const oversized = "a,b\n" + "x".repeat(MAX_CSV_BYTES);
    expect(() => parseCsv(oversized)).toThrow(/too large/i);
  });
  it("accepts text at the boundary", () => {
    expect(() => parseCsv("a,b\n1,2\n")).not.toThrow();
  });
});

describe("parseCsv", () => {
  it("parses comma-separated with quoted fields", () => {
    const rows = parseCsv('name,email,notes\n"Rahman, Omar",o@m.ae,"said ""hello"""\n');
    expect(rows).toEqual([
      ["name", "email", "notes"],
      ["Rahman, Omar", "o@m.ae", 'said "hello"'],
    ]);
  });
  it("auto-detects semicolon delimiter (French exports)", () => {
    const rows = parseCsv("nom;email\nOmar;o@m.ae\n");
    expect(rows).toEqual([
      ["nom", "email"],
      ["Omar", "o@m.ae"],
    ]);
  });
  it("skips blank lines and handles CRLF", () => {
    const rows = parseCsv("a,b\r\n1,2\r\n\r\n");
    expect(rows).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });
});

describe("guessMapping", () => {
  it("maps English and French headers", () => {
    expect(guessMapping(["Prénom", "Nom", "E-mail", "Téléphone", "Entreprise", "x"])).toEqual([
      "firstName",
      "lastName",
      "email",
      "phone",
      "companyName",
      "skip",
    ]);
  });

  it("maps Job Title and LinkedIn (previously dropped)", () => {
    expect(guessMapping(["Job Title", "job_title", "Position", "LinkedIn", "LinkedIn URL"])).toEqual([
      "jobTitle",
      "jobTitle",
      "jobTitle",
      "linkedinUrl",
      "linkedinUrl",
    ]);
  });

  it("distinguishes HQ / direct / mobile phone columns instead of collapsing them", () => {
    expect(guessMapping(["Mobile", "HQ Phone", "Direct Line"])).toEqual([
      "phone",
      "hqPhone",
      "directPhone",
    ]);
  });

  it("maps a Do not call column before any phone column can take it", () => {
    expect(guessMapping(["Do not call", "DNC", "do_not_call", "Mobile DNC", "Phone 1 DNC", "Mobile", "Vendor"])).toEqual([
      "doNotCall",
      "doNotCall",
      "doNotCall",
      "doNotCall",
      "doNotCall",
      "phone",
      "skip",
    ]);
  });

  it("raises Do Not Call on a yes, and never from anything else", () => {
    const mapping = guessMapping(["Name", "Mobile", "Do not call"]);
    const flag = (cell: string) => (rowToContactInput(["Ada Lovelace", "+15550100", cell], mapping) as { doNotCall?: boolean }).doNotCall;
    for (const yes of ["Yes", "true", "TRUE", "1", "y", "x", " DNC "]) expect(flag(yes), yes).toBe(true);
    for (const no of ["No", "false", "0", "", "maybe"]) expect(flag(no), no).toBeUndefined();
  });

  it("maps region headers but not Time Zone / Area Code, and round-trips its own export header", () => {
    expect(
      guessMapping(["Region", "Zone", "Region / location", "Time Zone", "Area Code"]),
    ).toEqual(["location", "location", "location", "skip", "skip"]);
  });
});

describe("rowToContactInput", () => {
  const mapping = guessMapping(["Full name", "Email", "Phone"]);
  it("splits full name and validates identity", () => {
    const input = rowToContactInput(["Omar Al Rahman", "o@m.ae", ""], mapping);
    expect(input).toMatchObject({ firstName: "Omar", lastName: "Al Rahman", email: "o@m.ae" });
  });
  it("rejects rows without email or phone", () => {
    const input = rowToContactInput(["Omar Rahman", "", ""], mapping);
    expect(input).toHaveProperty("error");
  });

  it("carries job title, LinkedIn and HQ/direct phones into the contact input", () => {
    const headers = ["Full name", "Email", "Job Title", "LinkedIn", "HQ Phone", "Direct Line"];
    const input = rowToContactInput(
      ["Omar Al Rahman", "o@m.ae", "CTO", "https://linkedin.com/in/omar", "+97141112222", "+97141113333"],
      guessMapping(headers),
    );
    expect(input).toMatchObject({
      jobTitle: "CTO",
      linkedinUrl: "https://linkedin.com/in/omar",
      hqPhone: "+97141112222",
      directPhone: "+97141113333",
    });
  });

  it("undoes the export's formula guard, so a Fennec CSV round-trips", () => {
    // toCsv writes `'- follow up` so a spreadsheet cannot execute it; re-importing
    // that file must give back what was exported, not a growing apostrophe.
    const rows = parseCsv("note,company\r\n'- follow up,'@Home\r\n");
    expect(rows[1]).toEqual(["- follow up", "@Home"]);
  });

  it("leaves an apostrophe that is not a guard alone", () => {
    const rows = parseCsv("name\r\n'tis Quoted\r\n");
    expect(rows[1]).toEqual(["'tis Quoted"]);
  });

  it("caps long cells so the imported contact can still be saved from the edit form", () => {
    // A prospecting export with a 180-character job title imported fine and then
    // could never be edited again: the modal pre-filled the stored title and
    // `contactUpdateSchema` rejected it on save, naming no field.
    const mapping = guessMapping(["Full name", "Email", "Job title", "Company", "Notes"]);
    const parsed = rowToContactInput(
      ["Omar Al Rahman", "o@m.ae", "Head of ".padEnd(180, "x"), "A".repeat(250), "n".repeat(11_000)],
      mapping,
    );
    expect("error" in parsed).toBe(false);
    if ("error" in parsed) return;
    expect(parsed.jobTitle).toHaveLength(120);
    expect(parsed.companyName).toHaveLength(200);
    expect(parsed.notes).toHaveLength(10_000);
    expect(contactUpdateSchema.safeParse(parsed).success).toBe(true);
  });

  it("caps both names, whether they arrive as two columns or one", () => {
    const split = rowToContactInput(
      ["F".repeat(150), "L".repeat(150), "o@m.ae"],
      guessMapping(["First name", "Last name", "Email"]),
    );
    expect(split).toMatchObject({ firstName: "F".repeat(120), lastName: "L".repeat(120) });

    const whole = rowToContactInput(
      [`${"F".repeat(150)} Lovelace`, "o@m.ae", ""],
      guessMapping(["Full name", "Email", "Phone"]),
    );
    expect(whole).toMatchObject({ firstName: "F".repeat(120), lastName: "Lovelace" });
  });
});

describe("parseCsv — an unpaired quote inside a field", () => {
  const sheet = [
    "Name,Email,Notes",
    'Alice,alice@acme.com,Needs 6" clearance',
    "Bob,bob@acme.com,Follow up Monday",
    "Carol,carol@acme.com,Sent proposal",
  ].join("\n");

  it("keeps every row instead of swallowing the rest of the file", () => {
    // Before the fix this returned 2 rows: the header, and Alice with Bob and
    // Carol buried inside her Notes cell. No error, no skipped-row entry — the
    // preview just said one row and the import created one contact.
    const rows = parseCsv(sheet);
    expect(rows).toHaveLength(4);
    expect(rows[1]).toEqual(["Alice", "alice@acme.com", 'Needs 6" clearance']);
    expect(rows[2]).toEqual(["Bob", "bob@acme.com", "Follow up Monday"]);
    expect(rows[3]).toEqual(["Carol", "carol@acme.com", "Sent proposal"]);
  });

  it("keeps the quote as a character, the way a spreadsheet writes it", () => {
    // Excel and Sheets emit this cell unquoted because it holds no delimiter.
    expect(parseCsv('a\n6" pipe\n')[1]).toEqual(['6" pipe']);
    expect(parseCsv('a,b\nSmith" & Co,x\n')[1]).toEqual(['Smith" & Co', "x"]);
  });

  it("still parses a properly quoted field", () => {
    // The regression guard for the fix: quoting at the start of a field must
    // keep working, escaped quotes included.
    const rows = parseCsv('name,notes\n"Rahman, Omar","said ""hello"""\n');
    expect(rows[1]).toEqual(["Rahman, Omar", 'said "hello"']);
  });

  it("does not resync on an odd number of quotes across the file", () => {
    // The nastiest shape: two unpaired quotes on different rows used to pair up
    // with each other, so the damage was not even contiguous.
    const rows = parseCsv('a,b\n5" x,one\n6" y,two\n7" z,three\n');
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r[1])).toEqual(["b", "one", "two", "three"]);
  });
});

// The templates the importers offer for download. A bare national number in
// one is read under the instance's PHONE_REGION, so "0555 12 34 56" was a UAE
// number on a UAE instance, a South African one on a ZA instance and nothing
// at all on a US one. Written with its "+", a phone is the same number on all.
describe("the example CSVs we ship", () => {
  it("write every phone so that every phone region reads it the same", () => {
    const regions = [PHONE_REGIONS.AE, PHONE_REGIONS.ZA, PHONE_REGIONS.US, PHONE_REGIONS.NONE];
    for (const name of ["companies", "contacts", "leads", "partners", "partnership-leads"]) {
      const [header, ...rows] = parseCsv(readFileSync(`public/${name}-example.csv`, "utf8"));
      const phoneColumns = header!.flatMap((h, i) => (/phone|mobile|direct|switchboard/i.test(h) ? [i] : []));
      expect(phoneColumns, name).not.toEqual([]);
      for (const cell of rows.flatMap((row) => phoneColumns.map((i) => row[i]).filter(Boolean))) {
        const read = regions.map((region) => normalizePhone(cell, region));
        expect(read[0], `${name}: ${cell}`).not.toBeNull();
        expect(new Set(read).size, `${name}: ${cell}`).toBe(1);
      }
    }
  });
});
