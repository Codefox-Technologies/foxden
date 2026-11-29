import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { detectFormat, fileHead, readTable, type TableRow } from "./index";
import { parseDelimited, sniffDelimiter } from "./delimited";
import { excelDate, isDateFormat, plainNumber, unescapeXml } from "./xlsx";

/**
 * Plan 03 P6: the list parser against golden files — what spreadsheets and people really upload. The two .xlsx
 * goldens were written by ExcelJS 4 (an independent writer: shared strings, custom date formats, the 1904 system, a
 * second sheet); the text goldens are byte-exact (a UTF-8 BOM with CRLF, Windows-1252 with `;`, Excel's `sep=` hint,
 * Excel's UTF-16 "Unicode text", lone CRs with `|`). One .xlsx is built here, part by part, for what ExcelJS never
 * writes: inline strings, rich text with phonetic guides, `_x000D_`, booleans, formula text and errors.
 */
const golden = (name: string) => path.join(__dirname, "golden", name);
async function rows(file: string, format: "csv" | "tsv" | "xlsx"): Promise<TableRow[]> {
  const out: TableRow[] = [];
  for await (const r of readTable(file, format)) out.push(r);
  return out;
}
const cellsOnly = (rs: TableRow[]) => rs.map(r => [r.row, r.cells] as const);

let dir: string;
beforeAll(async () => { dir = await mkdtemp(path.join(tmpdir(), "cape-parse-")); });
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

describe("CSV and TSV golden files", () => {
  it("a UTF-8 BOM with CRLF: quoted separators, doubled quotes and a line break inside a field; a blank row is counted, not read", async () => {
    expect(cellsOnly(await rows(golden("bom-crlf.csv"), "csv"))).toEqual([
      [1, ["Name", "Phone", "Company", "Notes"]],
      [2, ["Nkosi, Thandi", "082 123 4567", "Acme \"Best\" Ltd", "Line one\r\nline two"]],
      [3, ["Pieter", "+27 21 555 0100", "", ""]],
      // Row 4 is ",,," — four empty cells, a blank row.
      [5, ["Zoë", "0831112222", "Café Ünïcode", ""]],
    ]);
  });

  it("Windows-1252 (no BOM, not valid UTF-8) with `;` separators and a quoted `;`", async () => {
    expect(cellsOnly(await rows(golden("semicolon-1252.csv"), "csv"))).toEqual([
      [1, ["Naam", "Telefoon", "Bedrag"]],
      [2, ["Zoë", "082 123 4567", "1 250,50"]],
      [3, ["Renée", "+27 21; 555 0100", "3,5"]],
    ]);
  });

  it("Excel's `sep=;` first line sets the separator and is not a row", async () => {
    expect(cellsOnly(await rows(golden("sep-hint.csv"), "csv"))).toEqual([
      [2, ["Name", "Phone"]], [3, ["Ann", "0821234567"]], [4, ["Bob", "083 111 2222"]],
    ]);
  });

  it("Excel's UTF-16 \"Unicode text\": a little-endian BOM, tabs, a quoted tab", async () => {
    expect(cellsOnly(await rows(golden("unicode-text.txt"), "tsv"))).toEqual([
      [1, ["Name", "Phone", "City"]], [2, ["Ann Smith", "0821234567", "Krügersdorp"]], [3, ["Bo", "011\t555", ""]],
    ]);
  });

  it("lone CRs between rows, `|` separators, no final newline", async () => {
    expect(cellsOnly(await rows(golden("lone-cr-pipe.csv"), "csv"))).toEqual([
      [1, ["Name", "Phone"]], [2, ["Ann", "0821234567"]], [3, ["Bob", "0831112222"]],
    ]);
  });

  it("reads the same whichever way the text is cut into chunks (a quote, a doubled quote or a CRLF across the cut)", async () => {
    const text = 'a,b,c\r\n"x ""y"" z","1,2",3\r\n"multi\r\nline",,"""q"""\r\nlast,row,here';
    const whole: TableRow[] = [];
    for await (const r of parseDelimited((async function* () { yield text; })(), { delimiter: "," })) whole.push(r);
    expect(whole.map(r => r.cells)).toEqual([["a", "b", "c"], ['x "y" z', "1,2", "3"], ["multi\r\nline", "", '"q"'], ["last", "row", "here"]]);
    for (const size of [1, 2, 3, 5, 7]) {
      const pieces: string[] = [];
      for (let i = 0; i < text.length; i += size) pieces.push(text.slice(i, i + size));
      const cut: TableRow[] = [];
      for await (const r of parseDelimited((async function* () { yield* pieces; })(), { delimiter: "," })) cut.push(r);
      expect(cut, `chunks of ${size}`).toEqual(whole);
    }
  });

  it("the separator is the one that splits every first line alike", () => {
    expect(sniffDelimiter("a;b;c\n1;2,5;3\n")).toBe(";");
    expect(sniffDelimiter("name,phone\nAnn,082\n")).toBe(",");
    expect(sniffDelimiter("name\tphone\nAnn\t082\n")).toBe("\t");
    expect(sniffDelimiter('"a,b";c\n"d,e";f\n')).toBe(";");
    expect(sniffDelimiter("just one column\nrow\n")).toBe(",");
    expect(sniffDelimiter("a,b\tc\n1,2\t3\n", "\t")).toBe("\t");
  });

  it("50 000 rows are parsed in well under a second or two (the 60 s gate is end to end, in the integration suite)", async () => {
    const file = path.join(dir, "big.csv");
    const lines = ["Name,Phone,Company,Notes"];
    for (let i = 0; i < 50_000; i++) lines.push(`"Person ${i}",08${String(20_000_000 + i).padStart(8, "0")},"Company ${i % 97}, Ltd","note ${i}"`);
    await writeFile(file, lines.join("\r\n"));
    const started = performance.now();
    let n = 0;
    for await (const r of readTable(file, "csv")) { if (r.row > 1) n++; }
    const ms = performance.now() - started;
    expect(n).toBe(50_000);
    expect(ms).toBeLessThan(5000);
  });
});

describe("Excel golden files", () => {
  it("shared strings, phone numbers Excel stored as numbers, custom and short date formats, a skipped row", async () => {
    const got = await rows(golden("shared-dates.xlsx"), "xlsx");
    expect(cellsOnly(got)).toEqual([
      [1, ["Name", "Phone", "Mobile", "Signed up", "Last call", "Born", "Amount", "Notes"]],
      [2, ["Thandi Nkosi", "821234567", "+27 83 123 4567", "2026-10-11", "2026-10-11 14:30", "1990-05-17", "1250.5", "Prefers mornings, after 9"]],
      [3, ["Pieter van der Merwe", "27215550100", "", "2025-02-28", "2025-03-01 08:05", "", ""]],
      [5, ["Zoë Adams & Co <b>", "082 765 4321", "831112222", "1999-12-31", "", "", "42", "Line one\r\nline two"]],
    ]);
    // The numbers Excel stored as numbers are flagged (a phone whose leading 0 Excel dropped is recognisable later).
    expect(got[1].numeric?.[1]).toBe(true);
    expect(got[1].numeric?.[2]).toBe(false);
    expect(got[3].numeric?.[2]).toBe(true);
  });

  it("the 1904 date system; only the first sheet is read", async () => {
    expect(cellsOnly(await rows(golden("inline-1904.xlsx"), "xlsx"))).toEqual([
      [1, ["Full name", "Tel", "When"]],
      [2, ["Ann \"Annie\" Smith", "011 555 0100", "2026-01-02 09:00"]],
    ]);
  });

  it("inline strings, rich text with phonetic guides, `_x000D_`, booleans, formula text, errors, cells with no `r`", async () => {
    const sheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
      <row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c><c r="B1" t="inlineStr"><is><t>Phone</t></is></c><c r="C1" t="inlineStr"><is><t>Flag</t></is></c></row>
      <row r="2"><c r="A2" t="s"><v>0</v></c><c r="C2" t="b"><v>1</v></c><c r="D2" t="str"><f>A2&amp;"!"</f><v>Sato!</v></c><c r="E2" t="e"><v>#N/A</v></c></row>
      <row r="3"><c t="inlineStr"><is><t xml:space="preserve">Two_x000D_
lines &amp; more</t></is></c><c><v>2.7821123456E10</v></c></row>
      <row r="7"/>
    </sheetData></worksheet>`;
    const strings = `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="1" uniqueCount="1"><si><r><t>Sa</t></r><r><rPr><b/></rPr><t>to</t></r><rPh sb="0" eb="2"><t>サトウ</t></rPh></si></sst>`;
    const file = path.join(dir, "inline.xlsx");
    await writeFile(file, zip({
      "[Content_Types].xml": "<Types/>",
      "xl/workbook.xml": `<workbook><sheets><sheet name="One" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="/xl/worksheets/data.xml" Type="worksheet"/></Relationships>`,
      "xl/worksheets/data.xml": sheet,
      "xl/sharedStrings.xml": strings,
    }));
    expect(cellsOnly(await rows(file, "xlsx"))).toEqual([
      [1, ["Name", "Phone", "Flag"]],
      [2, ["Sato", "", "TRUE", "Sato!", "#N/A"]],
      [3, ["Two\r\nlines & more", "27821123456"]],
    ]);
  });

  it("a file that only calls itself .xlsx is refused in words, not with a crash", async () => {
    const file = path.join(dir, "fake.xlsx");
    await writeFile(file, "Name,Phone\nAnn,082\n");
    await expect(rows(file, "xlsx")).rejects.toThrow("not_a_zip");
  });
});

describe("cell values", () => {
  it("Excel serial dates, both systems, the 1900 leap-year bug, times", () => {
    expect(excelDate(1, "date", false)).toBe("1900-01-01");
    expect(excelDate(59, "date", false)).toBe("1900-02-28");
    expect(excelDate(61, "date", false)).toBe("1900-03-01");
    expect(excelDate(46306, "date", false)).toBe("2026-10-11");
    expect(excelDate(46306.604166667, "datetime", false)).toBe("2026-10-11 14:30");
    expect(excelDate(46306, "datetime", false)).toBe("2026-10-11");
    expect(excelDate(0.5, "time", false)).toBe("12:00");
    expect(excelDate(0, "date", true)).toBe("1904-01-01");
  });
  it("date formats are told from number formats", () => {
    for (const f of ["yyyy-mm-dd", "dd/mm/yyyy hh:mm", "m/d/yy", "[$-409]mmmm d, yyyy", "h:mm AM/PM", "[h]:mm:ss"]) expect(isDateFormat(f), f).toBe(true);
    for (const f of ["General", "0.00", "#,##0", "\"days\" 0", "[Red]0.00", "0%", "@"]) expect(isDateFormat(f), f).toBe(false);
  });
  it("numbers are written out in full", () => {
    expect(plainNumber("2.7821123456E10")).toBe("27821123456");
    expect(plainNumber("821234567")).toBe("821234567");
    expect(plainNumber("1250.5")).toBe("1250.5");
  });
  it("XML and OOXML escapes", () => {
    expect(unescapeXml("a &amp; b &lt;c&gt; &#233; &#x263A; _x000D__x000A_")).toBe("a & b <c> é ☺ \r\n");
  });
});

describe("what a file is", () => {
  it("by its first bytes before its name", async () => {
    expect(detectFormat("leads.csv", await fileHead(golden("shared-dates.xlsx")))).toBe("xlsx");
    expect(detectFormat("leads.xls", Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1]))).toBe("old_excel");
    expect(detectFormat("leads.xlsx", Buffer.from("Name,"))).toBe("unsupported");
    expect(detectFormat("leads.tsv", Buffer.from("Name\t"))).toBe("tsv");
    expect(detectFormat("export.txt", Buffer.from("Name\t"))).toBe("csv");
    expect(detectFormat("leads.pdf", Buffer.from("%PDF-1.7"))).toBe("unsupported");
  });
});

/** A minimal zip (deflated entries), enough for the reader under test. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, "utf8"), packed = deflateRawSync(data), nameBuf = Buffer.from(name, "utf8"), checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(checksum, 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(checksum, 16); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, packed); centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + packed.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
