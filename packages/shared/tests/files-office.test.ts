import { crc32 } from "node:zlib";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { extractDocumentText, extractFileText } from "../src/files/extract.ts";
import { DOCX_XML_BUDGET, OFFICE_XML_BUDGET, PPTX_MIME, XLSX_MIME, docxInflation, officeText } from "../src/files/office.ts";
import { readDocument } from "../src/files/read-document.ts";
import { deflatedZip } from "./helpers/zip-fixture.ts";

/**
 * A PowerPoint deck's and an Excel workbook's text: built here with JSZip, as a real
 * Office file is laid out, so no binary fixture is committed. The type is sniffed from the bytes, and
 * the text is what a person sees: slides in the deck's order with their notes, sheets in the
 * workbook's order with each row's cells in their columns.
 */

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rels = (items: Array<[id: string, type: string, target: string]>) =>
  `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items
    .map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`)
    .join("")}</Relationships>`;
const types = (main: string, part: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="${part}" ContentType="${main}"/></Types>`;
const para = (...runs: string[]) => `<a:p>${runs.map((r) => `<a:r><a:rPr lang="en-GB"/><a:t>${r}</a:t></a:r>`).join("")}</a:p>`;
const slide = (...paras: string[]) =>
  `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody>${paras.join("")}</p:txBody></p:sp><p:sp><p:txBody><a:p><a:fld id="{1}" type="slidenum"><a:t>7</a:t></a:fld></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;

/** A deck whose files are named against its order: slide2.xml is shown first. */
async function deck(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", types("application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml", "/ppt/presentation.xml"));
  zip.file("_rels/.rels", rels([["rId1", "officeDocument", "ppt/presentation.xml"]]));
  zip.file(
    "ppt/presentation.xml",
    `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="${REL}"><p:sldIdLst><p:sldId id="256" r:id="rId3"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>`,
  );
  zip.file("ppt/_rels/presentation.xml.rels", rels([["rId2", "slide", "slides/slide1.xml"], ["rId3", "slide", "slides/slide2.xml"]]));
  zip.file("ppt/slides/slide2.xml", slide(para("Northwind ", "&amp; Acme"), para("Why now")));
  zip.file("ppt/slides/_rels/slide2.xml.rels", rels([["rId1", "notesSlide", "../notesSlides/notesSlide1.xml"]]));
  zip.file("ppt/notesSlides/notesSlide1.xml", slide(para("Say the pricing out loud.")));
  zip.file("ppt/slides/slide1.xml", slide(para("Next steps"), `<a:p><a:r><a:t>Line one</a:t></a:r><a:br/><a:r><a:t>line two</a:t></a:r></a:p>`));
  return new Uint8Array(await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
}

/** A workbook with shared and inline strings, a gap between columns, a boolean and a hidden sheet of logins. */
async function workbook(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", types("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml", "/xl/workbook.xml"));
  zip.file("_rels/.rels", rels([["rId1", "officeDocument", "xl/workbook.xml"]]));
  zip.file(
    "xl/workbook.xml",
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/><sheet name="Logins" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>`,
  );
  zip.file("xl/_rels/workbook.xml.rels", rels([["rId1", "worksheet", "worksheets/sheet1.xml"], ["rId2", "worksheet", "worksheets/sheet2.xml"], ["rId3", "sharedStrings", "sharedStrings.xml"]]));
  zip.file(
    "xl/sharedStrings.xml",
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Item</t></si><si><t>Cost</t></si><si><r><t>Ho</t></r><r><rPr><b/></rPr><t xml:space="preserve">sting</t></r><rPh><t>x</t></rPh></si><si><t>user</t></si><si><t>password</t></si></sst>`,
  );
  const sheet = (rows: string) => `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`;
  zip.file(
    "xl/worksheets/sheet1.xml",
    sheet(
      `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="inlineStr"><is><t>Paid</t></is></c></row>` +
        `<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><f>SUM(1,2)</f><v>1200</v></c><c r="C2" s="1"/><c r="D2" t="b"><v>1</v></c></row>`,
    ),
  );
  zip.file("xl/worksheets/sheet2.xml", sheet(`<row r="1"><c r="A1" t="s"><v>3</v></c><c r="B1" t="s"><v>4</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>ops</t></is></c><c r="B2" t="inlineStr"><is><t>Tr0ub4dor&amp;3xq</t></is></c></row>`));
  return new Uint8Array(await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
}

describe("extractFileText", () => {
  it("reads a deck's slides in the deck's order, with their notes, and leaves out the slide number", async () => {
    const result = await extractFileText(await deck());
    expect(result).toMatchObject({ kind: "pptx", mime: PPTX_MIME, truncated: false });
    expect("text" in result && result.text).toBe(
      "## Slide 1\nNorthwind & Acme\nWhy now\n\nNotes:\nSay the pricing out loud.\n\n## Slide 2\nNext steps\nLine one\nline two\n",
    );
  });

  it("reads a workbook's sheets, hidden ones too, a row a line with its cells in their columns", async () => {
    const result = await extractFileText(await workbook());
    expect(result).toMatchObject({ kind: "xlsx", mime: XLSX_MIME, truncated: false });
    expect("text" in result && result.text).toBe("## Sheet: Budget\nItem\tCost\t\tPaid\nHosting\t1200\t\tTRUE\n\n## Sheet: Logins (hidden)\nuser\tpassword\nops\tTr0ub4dor&3xq\n");
  });

  it("stops at maxChars and says so", async () => {
    const result = await extractFileText(await deck(), { maxChars: 12 });
    expect(result).toMatchObject({ text: "## Slide 1\nN", truncated: true });
  });

  it("refuses a file that would inflate past its budget as too large, rather than reading it", async () => {
    // Deflated by zlib (helpers/zip-fixture.ts): JSZip's own deflate took seconds over the bomb.
    const bomb = new Uint8Array(
      deflatedZip(
        {
          "[Content_Types].xml": types("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml", "/xl/workbook.xml"),
          "xl/workbook.xml": `<workbook xmlns:r="${REL}"><sheets><sheet name="A" sheetId="1" r:id="rId1"/></sheets></workbook>`,
          "xl/_rels/workbook.xml.rels": rels([["rId1", "worksheet", "worksheets/sheet1.xml"]]),
          "xl/worksheets/sheet1.xml": Buffer.alloc(OFFICE_XML_BUDGET + 1, 0x20),
        },
        { runs: true },
      ),
    );
    expect(bomb.byteLength).toBeLessThan(1024 * 1024);
    expect(await extractFileText(bomb)).toEqual({ error: "document_too_large" });
  });

  it("refuses a DOCX zip bomb before Mammoth expands it (the 491 KB file that became 203 million characters)", async () => {
    const bomb = new Uint8Array(
      deflatedZip(
        {
          "[Content_Types].xml": types("application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml", "/word/document.xml"),
          "_rels/.rels": rels([["rId1", "officeDocument", "word/document.xml"]]),
          "word/document.xml": Buffer.alloc(DOCX_XML_BUDGET + 1, 0x20),
        },
        { runs: true },
      ),
    );
    expect(bomb.byteLength).toBeLessThan(1024 * 1024);
    expect(await extractDocumentText(bomb)).toEqual({ error: "document_too_large" });
    expect(await extractFileText(bomb)).toEqual({ error: "document_too_large" });
  });

  it("measures every part of a DOCX, whatever its name, and lets an already-compressed picture add only its own size", async () => {
    const budget = 10_000;
    const docx = async (name: string, body: Buffer) => {
      const zip = new JSZip();
      zip.file("_rels/.rels", rels([["rId1", "officeDocument", "word/document.xml"]]));
      zip.file("word/document.xml", "<w:document/>");
      zip.file(name, body);
      return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 9 } });
    };
    // Random bytes do not compress, as a JPEG does not: 50 KB of them is well past the budget, and allowed.
    const picture = Buffer.from(Array.from({ length: 50_000 }, () => Math.floor(Math.random() * 256)));
    expect(docxInflation(await docx("word/media/image1.jpeg", picture), budget)).toBe("within");
    // The same 50 KB of spaces deflates to almost nothing, so it inflates far past what the archive adds.
    expect(docxInflation(await docx("word/body.bin", Buffer.alloc(50_000, 0x20)), budget)).toBe("too_large");
    expect(docxInflation(Buffer.from("not a zip at all"), budget)).toBe("unreadable");
  });

  it("still reads an ordinary DOCX under the budget", async () => {
    const zip = new JSZip();
    zip.file("[Content_Types].xml", types("application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml", "/word/document.xml"));
    zip.file("_rels/.rels", rels([["rId1", "officeDocument", "word/document.xml"]]));
    zip.file(
      "word/document.xml",
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello fox</w:t></w:r></w:p></w:body></w:document>',
    );
    const docx = new Uint8Array(await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
    expect(await extractDocumentText(docx)).toMatchObject({ kind: "docx", text: expect.stringContaining("Hello fox") });
  });
});

/**
 * JSZip's archive with its central directory written again. `extra` adds fields to an entry; `zip64` moves
 * every entry's sizes and offset into a ZIP64 extra field (0x0001) and ends the archive with the ZIP64 end
 * record and its locator, the 32-bit fields of the end record saying so, as a streaming writer that always
 * emits ZIP64 (Apache POI, Commons Compress) lays it out.
 */
function rebuild(bytes: Buffer, { zip64 = false, extra = () => Buffer.alloc(0) }: { zip64?: boolean; extra?: (name: Buffer) => Buffer } = {}): Buffer {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = bytes.readUInt16LE(end + 10);
  const start = bytes.readUInt32LE(end + 16);
  const entries: Buffer[] = [];
  for (let n = 0, at = start; n < count; n++) {
    const head = Buffer.from(bytes.subarray(at, at + 46));
    const name = bytes.subarray(at + 46, at + 46 + head.readUInt16LE(28));
    at += 46 + name.length + head.readUInt16LE(30) + head.readUInt16LE(32);
    const fields = [extra(name)];
    if (zip64) {
      const field = Buffer.alloc(28);
      field.writeUInt16LE(0x0001, 0);
      field.writeUInt16LE(24, 2);
      field.writeBigUInt64LE(BigInt(head.readUInt32LE(24)), 4);
      field.writeBigUInt64LE(BigInt(head.readUInt32LE(20)), 12);
      field.writeBigUInt64LE(BigInt(head.readUInt32LE(42)), 20);
      for (const o of [20, 24, 42]) head.writeUInt32LE(0xffffffff, o);
      fields.push(field);
    }
    const all = Buffer.concat(fields);
    head.writeUInt16LE(all.length, 30);
    head.writeUInt16LE(0, 32);
    entries.push(head, name, all);
  }
  const directory = Buffer.concat(entries);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  if (!zip64) {
    eocd.writeUInt16LE(count, 8);
    eocd.writeUInt16LE(count, 10);
    eocd.writeUInt32LE(directory.length, 12);
    eocd.writeUInt32LE(start, 16);
    return Buffer.concat([bytes.subarray(0, start), directory, eocd]);
  }
  const record = Buffer.alloc(56);
  record.writeUInt32LE(0x06064b50, 0);
  record.writeBigUInt64LE(44n, 4);
  record.writeUInt16LE(45, 12);
  record.writeUInt16LE(45, 14);
  record.writeBigUInt64LE(BigInt(count), 24);
  record.writeBigUInt64LE(BigInt(count), 32);
  record.writeBigUInt64LE(BigInt(directory.length), 40);
  record.writeBigUInt64LE(BigInt(start), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(start + directory.length), 8);
  locator.writeUInt32LE(1, 16);
  eocd.writeUInt16LE(0xffff, 8);
  eocd.writeUInt16LE(0xffff, 10);
  eocd.writeUInt32LE(0xffffffff, 12);
  eocd.writeUInt32LE(0xffffffff, 16);
  return Buffer.concat([bytes.subarray(0, start), directory, record, locator, eocd]);
}

/** A small DOCX that Mammoth reads as "Hello fox". */
async function helloDocx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", types("application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml", "/word/document.xml"));
  zip.file("_rels/.rels", rels([["rId1", "officeDocument", "word/document.xml"]]));
  zip.file(
    "word/document.xml",
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello fox</w:t></w:r></w:p></w:body></w:document>',
  );
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

describe("docxInflation reads ZIP64", () => {
  it("measures a DOCX whose writer emitted ZIP64 records for every part, and Mammoth reads it as before", async () => {
    const docx = rebuild(await helloDocx(), { zip64: true });
    expect(docx.readUInt32LE(docx.length - 42)).toBe(0x07064b50);
    expect(docxInflation(docx, DOCX_XML_BUDGET)).toBe("within");
    expect(await extractDocumentText(docx)).toMatchObject({ kind: "docx", text: expect.stringContaining("Hello fox") });
  });

  it("refuses a malformed or inconsistent ZIP64 record as unreadable, without reading outside the buffer", async () => {
    const good = rebuild(await helloDocx(), { zip64: true });
    const record = good.length - 22 - 20 - 56;
    const locator = good.length - 22 - 20;
    // The first entry's ZIP64 extra field: its id and length, then uncompressed size, compressed size, offset.
    const entry = good.indexOf(Buffer.from([0x01, 0x00, 0x18, 0x00]), Number(good.readBigUInt64LE(record + 48)));
    const broken: Array<[string, (b: Buffer) => void]> = [
      ["no ZIP64 end record where the locator points", (b) => b.writeUInt32LE(0, record)],
      ["the locator pointing before the record", (b) => b.writeBigUInt64LE(BigInt(record - 1), locator + 8)],
      ["the locator pointing past the end of the file", (b) => b.writeBigUInt64LE(2n ** 40n, locator + 8)],
      ["a record whose own size disagrees with where it ends", (b) => b.writeBigUInt64LE(45n, record + 4)],
      ["a directory offset past the end of the file", (b) => b.writeBigUInt64LE(2n ** 40n, record + 48)],
      ["a directory offset no number holds exactly", (b) => b.writeBigUInt64LE(2n ** 60n, record + 48)],
      ["more entries than the directory has room for", (b) => (b.writeBigUInt64LE(2n ** 40n, record + 24), b.writeBigUInt64LE(2n ** 40n, record + 32))],
      ["entries on this disk disagreeing with the total", (b) => b.writeBigUInt64LE(BigInt(b.readUInt32LE(record + 32) + 1), record + 24)],
      ["an archive over several disks", (b) => b.writeUInt32LE(2, locator + 16)],
      ["an entry whose ZIP64 field is missing", (b) => b.writeUInt16LE(0x0009, entry)],
      ["an entry whose ZIP64 field runs past its extra fields", (b) => b.writeUInt16LE(200, entry + 2)],
      ["an entry whose local header offset is past the end", (b) => b.writeBigUInt64LE(2n ** 40n, entry + 20)],
    ];
    expect(entry).toBeGreaterThan(0);
    for (const [why, corrupt] of broken) {
      const bytes = Buffer.from(good);
      corrupt(bytes);
      expect(docxInflation(bytes, DOCX_XML_BUDGET), why).toBe("unreadable");
    }
    // The directory itself is refused, never a read that ran out of range (the deck reader shares it), except
    // the last: there only the part's own data is out of reach, which the measuring read refuses.
    for (const [why, corrupt] of broken.slice(0, -1)) {
      const bytes = Buffer.from(good);
      corrupt(bytes);
      expect(() => officeText(bytes, "pptx"), why).toThrow("not a zip this reads");
    }
  });

  it("refuses a second ZIP64 locator hidden in the comment, which JSZip would follow to another directory", async () => {
    const good = rebuild(await helloDocx(), { zip64: true });
    const comment = Buffer.concat([Buffer.from([0x50, 0x4b, 0x06, 0x07]), Buffer.alloc(16)]);
    const bytes = Buffer.concat([good, comment]);
    bytes.writeUInt16LE(comment.length, good.length - 2);
    expect(docxInflation(bytes, DOCX_XML_BUDGET)).toBe("unreadable");
  });
});

describe("docxInflation agrees with JSZip about which bytes are which part", () => {
  it("refuses a directory that stops short of its end record, which JSZip would read shifted by the gap (as if data were prepended)", async () => {
    const good = await helloDocx();
    expect(docxInflation(good, DOCX_XML_BUDGET)).toBe("within");
    const end = good.length - 22;
    const gapped = Buffer.concat([good.subarray(0, end), Buffer.alloc(64), good.subarray(end)]);
    expect(docxInflation(gapped, DOCX_XML_BUDGET)).toBe("unreadable");
  });

  it("refuses a directory with entries past the count, which JSZip reads on regardless", async () => {
    const bytes = await helloDocx();
    const end = bytes.length - 22;
    bytes.writeUInt16LE(bytes.readUInt16LE(end + 10) - 1, end + 8);
    bytes.writeUInt16LE(bytes.readUInt16LE(end + 10) - 1, end + 10);
    expect(docxInflation(bytes, DOCX_XML_BUDGET)).toBe("unreadable");
  });

  it("refuses a picture renamed by a Unicode path field (0x7075) into the main document, as JSZip would read it", async () => {
    const zip = new JSZip();
    zip.file("_rels/.rels", rels([["rId1", "officeDocument", "word/body.bin"]]));
    zip.file("word/document.xml", "<w:document/>");
    zip.file("word/_rels/document.xml.rels", rels([["rId1", "image", "media/image1.jpeg"]]));
    zip.file("word/media/image1.jpeg", Buffer.alloc(20_000, 0x20));
    const plain = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    const renamed = rebuild(plain, {
      extra: (name) => {
        if (name.toString() !== "word/media/image1.jpeg") return Buffer.alloc(0);
        const path = Buffer.from("word/body.bin");
        const field = Buffer.alloc(9 + path.length);
        field.writeUInt16LE(0x7075, 0);
        field.writeUInt16LE(5 + path.length, 2);
        field.writeUInt8(1, 4);
        field.writeUInt32LE(crc32(name), 5);
        path.copy(field, 9);
        return field;
      },
    });
    // The attack is real: JSZip, which Mammoth reads with, calls the picture word/body.bin.
    expect((await JSZip.loadAsync(renamed)).file("word/body.bin")).not.toBeNull();
    expect(docxInflation(renamed, 10_000)).toBe("unreadable");
  });
});

describe("docxInflation holds every part Mammoth may parse as XML to the XML budget", () => {
  const budget = 10_000;
  // Past the XML budget, but within the budget plus the archive's size that every part together may take.
  const bomb = Buffer.alloc(12_000, 0x20);
  /** A DOCX of these parts, padded by a comment so the archive's own size leaves room for the bomb in the total. */
  const pack = async (parts: Record<string, string | Buffer>) => {
    const zip = new JSZip();
    zip.file("word/document.xml", "<w:document/>");
    for (const [name, body] of Object.entries(parts)) zip.file(name, body);
    return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 9 }, comment: "x".repeat(8_000) });
  };

  it("refuses a bomb the package relationships make the main document, though it is not named .xml (word/body.bin)", async () => {
    expect(docxInflation(await pack({ "_rels/.rels": rels([["rId1", "officeDocument", "word/body.bin"]]), "word/body.bin": bomb }), budget)).toBe("too_large");
    // The same bytes referenced only as a picture are held to the total alone, which they fit.
    expect(docxInflation(await pack({ "_rels/.rels": rels([["rId1", "image", "word/body.bin"]]), "word/body.bin": bomb }), budget)).toBe("within");
  });

  it("refuses a bomb named by any part's relationships, not only the package's", async () => {
    const parts = {
      "_rels/.rels": rels([["rId1", "officeDocument", "word/document.xml"]]),
      "word/_rels/document.xml.rels": rels([["rId1", "footnotes", "notes.dat"]]),
      "word/notes.dat": bomb,
    };
    expect(docxInflation(await pack(parts), budget)).toBe("too_large");
  });

  it("lets a picture-heavy DOCX through: a picture is held to the total only", async () => {
    // Random bytes do not compress, as a JPEG does not: 50 KB of them, five times the XML budget.
    const picture = Buffer.from(Array.from({ length: 50_000 }, () => Math.floor(Math.random() * 256)));
    const zip = new JSZip();
    zip.file("_rels/.rels", rels([["rId1", "officeDocument", "word/document.xml"]]));
    zip.file("word/document.xml", "<w:document/>");
    zip.file("word/_rels/document.xml.rels", rels([["rId1", "image", "media/image1.jpeg"]]));
    zip.file("word/media/image1.jpeg", picture);
    expect(docxInflation(await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }), budget)).toBe("within");
  });
});

describe("readDocument with a workbook", () => {
  it("reads it in the reader's process and redacts a password column", async () => {
    const result = await readDocument({ bytes: await workbook() }, { maxInputBytes: 10 * 1024 * 1024, maxChars: 10_000 });
    expect(result).toMatchObject({ file: { kind: "xlsx", mime: XLSX_MIME, hits: [{ kind: "password-column", line: 7 }] } });
    expect("file" in result && result.file!.text).toContain("ops\t[credential removed]");
  });
});
