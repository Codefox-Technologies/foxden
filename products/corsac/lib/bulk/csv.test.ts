import { describe, expect, it } from "vitest";
import {
  BULK_MAX_ROWS,
  expectedColumns,
  parseCsv,
  previewCsv,
  validateRows,
  type BulkTemplateShape,
} from "./csv";

const SHAPE: BulkTemplateShape = {
  roles: [
    { roleName: "Client", role: "signer" },
    { roleName: "Witness", role: "cc" },
  ],
  prefillable: [
    { fieldId: "fld_company", label: "Company", type: "text" },
    { fieldId: "fld_agree", label: "Agreed", type: "checkbox" },
    { fieldId: "fld_unlabelled", label: null, type: "text" },
  ],
};

const HEADER = "Client name,Client email,Witness name,Witness email";

describe("parseCsv", () => {
  it("reads quotes, doubled quotes, commas and newlines inside quotes", () => {
    expect(parseCsv('a,"b,c","d ""e""","f\ng"\n1,2,3,4')).toEqual([
      ["a", "b,c", 'd "e"', "f\ng"],
      ["1", "2", "3", "4"],
    ]);
  });

  it("accepts CRLF, a BOM, a missing final newline and skips blank lines", () => {
    expect(parseCsv("﻿a,b\r\n\r\n1,2\r\n,\r\n3,4")).toEqual([
      ["a", "b"],
      ["1", "2"],
      ["3", "4"],
    ]);
  });

  it("keeps empty cells in place", () => {
    expect(parseCsv("a,,c\n,,")).toEqual([["a", "", "c"]]);
  });
});

describe("expectedColumns", () => {
  it("names a name and an email column per role, and a Prefill column per labelled field", () => {
    const c = expectedColumns(SHAPE);
    expect(c.roleColumns.map((r) => [r.name, r.email])).toEqual([
      ["Client name", "Client email"],
      ["Witness name", "Witness email"],
    ]);
    expect(c.prefillColumns.map((p) => p.header)).toEqual(["Prefill: Company", "Prefill: Agreed"]);
  });
});

describe("previewCsv", () => {
  it("turns clean rows into bindings, matching headers without regard to case or spacing", () => {
    const p = previewCsv(
      SHAPE,
      "client  NAME, Client Email ,witness name,witness email,Title\nAna,ANA@acme.com,Cara,cara@acme.com,Order 1",
    );
    expect(p.fileErrors).toEqual([]);
    expect(p.ok).toBe(true);
    expect(p.rows[0].bulkRow).toEqual({
      title: "Order 1",
      bindings: [
        { roleName: "Client", name: "Ana", email: "ANA@acme.com" },
        { roleName: "Witness", name: "Cara", email: "cara@acme.com" },
      ],
    });
  });

  it("maps prefill columns to the template's field ids and skips blanks", () => {
    const p = previewCsv(
      SHAPE,
      `${HEADER},Prefill: Company,Prefill: Agreed\nAna,a@x.com,C,c@x.com,Acme,yes\nBen,b@x.com,D,d@x.com,,`,
    );
    expect(p.ok).toBe(true);
    expect(p.rows[0].bulkRow?.prefill).toEqual({
      fld_company: { value: "Acme" },
      fld_agree: { value: "checked" },
    });
    expect(p.rows[1].bulkRow?.prefill).toBeUndefined();
  });

  it("flags a checkbox cell that is not 'checked' or blank", () => {
    const p = previewCsv(SHAPE, `${HEADER},Prefill: Agreed\nAna,a@x.com,C,c@x.com,maybe`);
    expect(p.ok).toBe(false);
    expect(p.rows[0].errors).toEqual(['Prefill: Agreed must be "checked" or blank']);
  });

  it("names each row's problems: missing role cells and a bad email", () => {
    const p = previewCsv(SHAPE, `${HEADER}\n,ana@acme.com,Cara,cara@acme\nAna,,,`);
    expect(p.ok).toBe(false);
    expect(p.rows[0].errors).toEqual([
      "Missing Client name",
      'Witness email "cara@acme" is not an email address',
    ]);
    expect(p.rows[1].errors).toEqual([
      "Missing Client email",
      "Missing Witness name",
      "Missing Witness email",
    ]);
    expect(p.rows[0].bulkRow).toBeUndefined();
  });

  it("flags the second and later copies of a row as duplicates, case-insensitively", () => {
    const p = previewCsv(
      SHAPE,
      `${HEADER}\nAna,ana@acme.com,C,c@x.com\nAna B,ANA@acme.com,C,c@x.com\nAna,ana@acme.com,D,d@x.com`,
    );
    expect(p.rows.map((r) => r.errors)).toEqual([[], ["Duplicate of an earlier row"], []]);
  });

  it("the same people on a different title is not a duplicate", () => {
    const p = previewCsv(
      SHAPE,
      `Title,${HEADER}\nA,Ana,ana@acme.com,C,c@x.com\nB,Ana,ana@acme.com,C,c@x.com`,
    );
    expect(p.ok).toBe(true);
  });

  it("refuses the file for a missing, unknown or repeated column", () => {
    const p = previewCsv(SHAPE, "Client name,Client e-mail,Client name\nAna,a@x.com,Ana");
    expect(p.ok).toBe(false);
    expect(p.rows).toEqual([]);
    expect(p.fileErrors).toEqual(
      expect.arrayContaining([
        'Column "Client name" appears more than once',
        'Unknown column "Client e-mail"',
        'Missing column "Client email"',
        'Missing column "Witness name"',
        'Missing column "Witness email"',
      ]),
    );
  });

  it("refuses an empty file and a header with no rows", () => {
    expect(previewCsv(SHAPE, "").fileErrors).toEqual(["The file is empty"]);
    expect(previewCsv(SHAPE, `${HEADER}\n`).fileErrors).toEqual(["The file has a header but no rows"]);
  });

  it(`accepts ${BULK_MAX_ROWS} rows and refuses ${BULK_MAX_ROWS + 1}`, () => {
    const body = (n: number) =>
      Array.from({ length: n }, (_, i) => `A${i},a${i}@x.com,C,c${i}@x.com`).join("\n");
    expect(previewCsv(SHAPE, `${HEADER}\n${body(BULK_MAX_ROWS)}`).ok).toBe(true);
    const over = previewCsv(SHAPE, `${HEADER}\n${body(BULK_MAX_ROWS + 1)}`);
    expect(over.ok).toBe(false);
    expect(over.rows).toEqual([]);
    expect(over.fileErrors).toEqual([`A batch is at most ${BULK_MAX_ROWS} rows; this file has ${BULK_MAX_ROWS + 1}`]);
  });

  it("flags a row with more cells than the header", () => {
    const p = previewCsv(SHAPE, `${HEADER}\nAna,a@x.com,C,c@x.com,extra`);
    expect(p.rows[0].errors).toEqual(["More cells than the header has columns"]);
  });
});

describe("validateRows (the JSON path)", () => {
  const good = {
    bindings: [
      { roleName: "Client", name: "Ana", email: "ana@acme.com" },
      { roleName: "Witness", name: "Cara", email: "cara@acme.com" },
    ],
  };

  it("passes clean rows", () => {
    expect(validateRows(SHAPE, [good])).toEqual([]);
  });

  it("reports unknown, repeated and unbound roles by 1-based row", () => {
    const out = validateRows(SHAPE, [
      good,
      { bindings: [{ roleName: "Client", name: "A", email: "a@x.com" }, { roleName: "Client", name: "B", email: "b@x.com" }] },
      { bindings: [...good.bindings, { roleName: "Ghost", name: "G", email: "g@x.com" }] },
    ]);
    expect(out.map((o) => o.row)).toEqual([2, 3]);
    expect(out[0].errors).toEqual(
      expect.arrayContaining(['Role "Client" appears more than once', "Missing Witness name"]),
    );
    expect(out[1].errors).toEqual(['The template has no role "Ghost"']);
  });

  it("rejects prefill on a field the template cannot prefill, and a duplicate row", () => {
    const out = validateRows(SHAPE, [
      { ...good, prefill: { fld_nope: { value: "x" } } },
      good,
      good,
    ]);
    expect(out).toEqual([
      { row: 1, errors: ["Field fld_nope cannot be prefilled (text and checkbox fields only)"] },
      { row: 3, errors: ["Duplicate of an earlier row"] },
    ]);
  });
});
