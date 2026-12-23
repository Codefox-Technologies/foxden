// The Rust reader held to recorded answers: every synthetic fixture (the recorded bombs, rebuilt here, and the shapes
// PDF.js, Mammoth and the office readers gave trouble with) read by the binary and compared with expected.json.
//
//   node scripts/fixtures.mjs [--binary <path>] [--record]
//
// expected.json's `file` answers are the Node reader's own, recorded just before it was removed, so they
// are an independent reading and not the binary's; `pages` (a page at a time) are the binary's, since the two never
// joined items alike on every page. --record rewrites the file from the binary: read its diff before keeping it.
// Made-up credentials carry the run 0123456789abcdef.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { deflateSync } from "node:zlib";
import { fileTypeFromBuffer } from "../../shared/node_modules/file-type/source/index.js";
import { deflatedZip } from "../../shared/tests/helpers/zip-fixture.ts";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const value = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const binary = resolve(value("--binary", join(here, "..", "target", "release", "foxden-doc-reader")));
const expectedPath = join(here, "expected.json");
const LIMITS = { maxInputBytes: 25 * 1024 * 1024, maxChars: 10_000_000, keepFileText: true };

// ---- synthetic fixtures ---------------------------------------------------------------------------------------

const CT = (main) => `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${main}</Types>`;
const RELS = (target) => `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="${target}"/></Relationships>`;
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function docx(body) {
  return deflatedZip({
    "[Content_Types].xml": CT('<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'),
    "_rels/.rels": RELS("word/document.xml"),
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}</w:body></w:document>`,
  });
}

/** A DOCX whose text runs to `chars` characters, a made-up credential every `every` paragraphs. */
function docxOf(chars, every = 0) {
  const para = `<w:p><w:r><w:t>${"A".repeat(1_000)}</w:t></w:r></w:p>`;
  const secret = `<w:p><w:r><w:t>password: Tr0ub4dor0123456789abcdef</w:t></w:r></w:p>`;
  const n = Math.ceil(chars / 1_000);
  const parts = [];
  for (let i = 0; i < n; i++) parts.push(every && i % every === 0 ? secret : para);
  return docx(parts.join(""));
}

const MIXED_DOCX = docx(
  [
    '<w:p><w:r><w:t xml:space="preserve">Account notes </w:t></w:r><w:r><w:tab/><w:t>tabbed</w:t><w:br/><w:t>after a break</w:t></w:r></w:p>',
    '<w:p><w:hyperlink w:anchor="x"><w:r><w:t>a link</w:t></w:r></w:hyperlink><w:ins><w:r><w:t> inserted</w:t></w:r></w:ins><w:del><w:r><w:delText>deleted</w:delText></w:r></w:del></w:p>',
    '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>7</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>',
    '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>user</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>password</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>admin</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Tr0ub4dor&amp;0123456789abcdef</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
    '<w:p><w:pPr><w:rPr><w:del w:id="1"/></w:rPr></w:pPr><w:r><w:t>joined </w:t></w:r></w:p><w:p><w:r><w:t>to the next &#x263A; &lt;ok&gt;</w:t></w:r></w:p>',
    '<w:sdt><w:sdtContent><w:p><w:r><w:t>in a control</w:t></w:r></w:p></w:sdtContent></w:sdt><w:p><w:r><w:noBreakHyphen/><w:softHyphen/><w:t>api_key = 0123456789abcdefXYZ</w:t></w:r></w:p>',
  ].join(""),
);

const PRES = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const slide = (words) => `<p:sld ${PRES}><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${words}</a:t></a:r><a:br/><a:r><a:t>second line &amp; more</a:t></a:r></a:p><a:p><a:fld id="1" type="slidenum"><a:t>9</a:t></a:fld></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
const PPTX = deflatedZip({
  "[Content_Types].xml": CT('<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'),
  "_rels/.rels": RELS("ppt/presentation.xml"),
  "ppt/presentation.xml": `<p:presentation ${PRES}><p:sldIdLst><p:sldId id="257" r:id="rId3"/><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`,
  "ppt/_rels/presentation.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>',
  "ppt/slides/slide1.xml": slide("First slide, token: 0123456789abcdefGHIJ"),
  "ppt/slides/slide2.xml": slide("Shown first"),
  "ppt/slides/_rels/slide2.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>',
  "ppt/notesSlides/notesSlide1.xml": `<p:notes ${PRES}><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Speaker notes</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
});

const SS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const XLSX = deflatedZip({
  "[Content_Types].xml": CT('<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'),
  "_rels/.rels": RELS("xl/workbook.xml"),
  "xl/workbook.xml": `<workbook ${SS}><sheets><sheet name="Logins" sheetId="1" r:id="rId1"/><sheet name="Old &amp; hidden" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
  "xl/sharedStrings.xml": `<sst ${SS}><si><t>user</t></si><si><t>password</t></si><si><r><t>multi</t></r><r><t>run</t></r><rPh><t>x</t></rPh></si></sst>`,
  "xl/worksheets/sheet1.xml": `<worksheet ${SS}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>admin</t></is></c><c r="C2" t="inlineStr"><is><t>Tr0ub4dor0123456789abcdef</t></is></c><c r="D2" t="b"><v>1</v></c><c r="E2"><v>42.5</v></c></row><row r="3"><c r="B3" t="s"><v>2</v></c></row></sheetData></worksheet>`,
  "xl/worksheets/sheet2.xml": `<worksheet ${SS}><sheetData><row r="1"><c r="XFD1"><v>far</v></c></row></sheetData></worksheet>`,
});

/** A one-page PDF whose content stream shows `runs` text runs, each its own BT block at its own place. */
function pdfOf(runs, label = "w") {
  const ops = [];
  for (let i = 0; i < runs; i++) ops.push(`BT /F1 9 Tf ${30 + (i % 50) * 11} ${770 - (Math.floor(i / 50) % 70) * 11} Td (${label}${i % 89}) Tj ET`);
  const stream = deflateSync(Buffer.from(ops.join("\n"), "latin1"), { level: 9 });
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
  ];
  const parts = [Buffer.from("%PDF-1.4\n", "latin1")];
  const offsets = [];
  let at = parts[0].length;
  const push = (b) => {
    parts.push(b);
    at += b.length;
  };
  objs.forEach((o, i) => {
    offsets.push(at);
    push(Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, "latin1"));
  });
  offsets.push(at);
  push(Buffer.concat([Buffer.from(`5 0 obj\n<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`, "latin1"), stream, Buffer.from("\nendstream\nendobj\n", "latin1")]));
  const xref = at;
  push(Buffer.from(`xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, "latin1"));
  return Buffer.concat(parts);
}

/** A PDF of one line of Helvetica per page (the shape of the reader's own tests). */
function pdfLines(lines) {
  const objects = [];
  const pageIds = lines.map((_, i) => 4 + i * 2);
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${lines.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  lines.forEach((line, i) => {
    const stream = `BT /F1 18 Tf 72 720 Td (${line}) Tj ET`;
    objects[pageIds[i]] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageIds[i] + 1} 0 R >>`;
    objects[pageIds[i] + 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  let out = "%PDF-1.4\n";
  const offsets = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = out.length;
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/**
 * A PDF from its objects, numbered from 1 in order: a string is written as it is, `{ dict, stream }` as a stream
 * of those bytes. Object 1 is the catalog.
 */
function pdfObjects(objects) {
  let out = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((o, i) => {
    offsets.push(out.length);
    const body = typeof o === "string" ? o : `<< ${o.dict} /Length ${o.stream.length} >>\nstream\n${o.stream}\nendstream`;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** A one-page PDF in Helvetica (`/F1`), its content `ops`, with an optional crop box. */
function pdfPage(ops, { cropBox } = {}) {
  return pdfObjects([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]${cropBox ? ` /CropBox [${cropBox.join(" ")}]` : ""} /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    { dict: "", stream: ops.join("\n") },
  ]);
}

/**
 * A one-page PDF in a CID font with no embedded program: its glyphs' widths from `/W` (`widths`), their text from
 * a ToUnicode CMap (`toUnicode`, the CMap's body), drawn by `ops` (`/F1`), with a form `/Fm` drawing `form` when
 * there is one.
 */
function pdfCid(ops, widths, toUnicode, form) {
  const cmap = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${toUnicode}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
  return pdfObjects([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >>${form ? " /XObject << /Fm 9 0 R >>" : ""} >> /Contents 8 0 R >>`,
    "<< /Type /Font /Subtype /Type0 /BaseFont /Sample /Encoding /Identity-H /DescendantFonts [5 0 R] /ToUnicode 7 0 R >>",
    `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Sample /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 6 0 R /CIDToGIDMap /Identity /DW 0 /W [${widths}] >>`,
    "<< /Type /FontDescriptor /FontName /Sample /Flags 32 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >>",
    { dict: "", stream: cmap },
    { dict: "", stream: ops.join("\n") },
    ...(form ? [{ dict: "/Type /XObject /Subtype /Form /BBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >>", stream: form.join("\n") }] : []),
  ]);
}

// What PDF.js's text-content builder does that the Rust reader's first layout did not (pull request
// "doc-reader-rs: PDF text as PDF.js joins it"), made up here: each the shape of a file of the repository's corpus
// that read differently, or a limit or edge case raised in review.
const PDF_RULES = [
  [
    "PDF, a CID font's /W ranges, glyph by glyph",
    pdfCid(
      ["BT /F1 20 Tf 1 0 0 1 72 700 Tm", "<0001> Tj 12 0 Td <0002> Tj 12 0 Td <0001> Tj 12 0 Td <0003> Tj 12 0 Td <0004> Tj 8 0 Td <0005> Tj", "ET"],
      "1 3 600 4 [400] 5 5 600",
      "2 beginbfchar\n<0004> <0020>\n<0005> <0067>\nendbfchar\n1 beginbfrange\n<0001> <0003> [<0032> <0030> <0037>]\nendbfrange",
    ),
  ],
  [
    "PDF, a ToUnicode CMap with an odd-length string",
    pdfCid(["BT /F1 20 Tf 72 700 Td <00010002> Tj <0003> Tj ET"], "1 [500 500 500]", "3 beginbfchar\n<0001> <0041>\n<0002> <1f4c4>\n<0003> <0042>\nendbfchar"),
  ],
  [
    "PDF, a space glyph kerned back to nothing",
    pdfPage(["BT /F1 12 Tf 72 700 Td [(close ) 260 (up) ( and ) -40 (wide) ( apart)] TJ ET"]),
  ],
  [
    "PDF, wide text by its matrix, kerned a tenth apart",
    pdfPage(["BT /F1 12 Tf 1.6 0 0 1 72 700 Tm [(wide) -100 (type) -700 (then) ( gap)] TJ ET"]),
  ],
  [
    "PDF, text turned a quarter",
    pdfPage(["BT /F1 14 Tf 0 1 -1 0 300 200 Tm (Turned words) Tj 0 -20 Td (next line) Tj ET"]),
  ],
  [
    "PDF, a word outside the crop box",
    pdfPage(["BT /F1 12 Tf 72 700 Td (Inside the page) Tj 400 0 Td (cropped away) Tj ET"], { cropBox: [0, 0, 400, 792] }),
  ],
  [
    "PDF, text squeezed by Tz, kerned a tenth apart",
    pdfPage(["BT /F1 10 Tf 72 700 Td [(ab) -75 (cd)] TJ 50 Tz 0 -20 Td [(ab) -150 (cd)] TJ q 200 Tz Q [(ef) -150 (gh)] TJ ET"]),
  ],
  [
    "PDF, one /W range repeated 65 times",
    pdfCid(
      ["BT /F1 20 Tf 72 700 Td <0001> Tj 12 0 Td <0002> Tj 12 0 Td <0001> Tj 12 0 Td <0003> Tj ET"],
      Array(65).fill("0 65535 600").join(" "),
      "1 beginbfrange\n<0001> <0003> [<0032> <0030> <0037>]\nendbfrange",
    ),
  ],
  [
    // PDF.js walks this range a CID at a time and runs out of memory: the Rust reader has only to answer.
    "PDF, a /W range from a negative CID (Node gives up)",
    pdfCid(
      ["BT /F1 20 Tf 72 700 Td <0001> Tj 12 0 Td <0002> Tj 12 0 Td <0003> Tj ET"],
      "-1000000000000 0 600 1 3 600",
      "1 beginbfrange\n<0001> <0003> [<0032> <0030> <0037>]\nendbfrange",
    ),
  ],
  [
    "PDF, a crop box without area",
    pdfPage(["BT /F1 12 Tf 72 700 Td (The crop box is refused) Tj ET"], { cropBox: [0, 0, 0, 0] }),
  ],
  [
    // "Hello" in 1-unit Helvetica at 12 ends at 99.336; the "x" at 8 starts one unit later, an eighth of its size.
    "PDF, the text matrix rescaled mid-line",
    pdfPage(["BT /F1 1 Tf 12 0 0 12 72 700 Tm (Hello) Tj 8 0 0 8 100.336 700 Tm (x) Tj 8 0 0 8 72 600 Tm (Hello) Tj 12 0 0 12 112.224 600 Tm (y) Tj ET"]),
  ],
  [
    // "काम": a spacing vowel sign between two consonants is a glyph of its own to PDF.js, not a diacritic.
    "PDF, a Devanagari word with a spacing vowel sign",
    pdfCid(
      ["BT /F1 20 Tf 72 700 Td <000100020003> Tj ET"],
      "1 [600 300 600]",
      "3 beginbfchar\n<0001> <0915>\n<0002> <093e>\n<0003> <092e>\nendbfchar",
    ),
  ],
  [
    // "éx" with the accent as a glyph of its own that has a width: PDF.js lays it on the "e" and moves on by none.
    "PDF, a combining accent with a width of its own",
    pdfCid(
      ["BT /F1 20 Tf 72 700 Td <000100020003> Tj ET"],
      "1 [500 300 500]",
      "3 beginbfchar\n<0001> <0065>\n<0002> <0301>\n<0003> <0078>\nendbfchar",
    ),
  ],
  [
    // The accent's width moves nothing on in its own text object only: the next one, placed by `cm` alone a fifth of
    // its size after the first "x" ends, is a word of its own ("éx x"), as PDF.js has it.
    "PDF, a combining accent, then a text object placed by its CTM",
    pdfCid(
      ["q 1 0 0 1 72 700 cm BT /F1 20 Tf <000100020003> Tj ET Q q 1 0 0 1 96 700 cm BT /F1 20 Tf <0003> Tj ET Q"],
      "1 [500 300 500]",
      "3 beginbfchar\n<0001> <0065>\n<0002> <0301>\n<0003> <0078>\nendbfchar",
    ),
  ],
  [
    // A form drawn inside the text (out of the specification, read all the same): PDF.js reads its text with a state
    // of its own, accents and all, and the text it interrupted goes on from where it was, its accent's drift kept.
    "PDF, a form with accents drawn in the middle of squeezed text",
    pdfCid(
      ["BT /F1 20 Tf 50 Tz 72 700 Td <000100020003> Tj /Fm Do <0003> Tj 0 -30 Td <0003> Tj ET"],
      "1 [500 300 500]",
      "3 beginbfchar\n<0001> <0065>\n<0002> <0301>\n<0003> <0078>\nendbfchar",
      ["BT /F1 20 Tf 72 500 Td <0001000200010002> Tj ET"],
    ),
  ],
  [
    // A move just before a form is the text's own: the accent's drift ends there, not after the form.
    "PDF, a form drawn after the text moves on from an accent",
    pdfCid(
      ["BT /F1 20 Tf 72 700 Td <000100020003> Tj 26 0 Td /Fm Do <0003> Tj ET"],
      "1 [500 300 500]",
      "3 beginbfchar\n<0001> <0065>\n<0002> <0301>\n<0003> <0078>\nendbfchar",
      ["BT /F1 20 Tf 72 500 Td <0003> Tj ET"],
    ),
  ],
  [
    // A form that moves after its last glyph moves its own text only: the accent's drift outside it stays.
    "PDF, a form that moves after its last glyph, inside text with an accent",
    pdfCid(
      ["BT /F1 20 Tf 72 700 Td <000100020003> Tj /Fm Do <0003> Tj ET"],
      "1 [500 300 500]",
      "3 beginbfchar\n<0001> <0065>\n<0002> <0301>\n<0003> <0078>\nendbfchar",
      ["BT /F1 20 Tf 72 500 Td <0003> Tj 0 -30 Td ET"],
    ),
  ],
  [
    // "⚠️" is one glyph whose text ends in a variation selector, a nonspacing mark: PDF.js lays it on the line
    // before, so the word after it starts a line of its own.
    "PDF, an emoji with a variation selector starting a line",
    pdfCid(
      ["BT /F1 20 Tf 72 700 Td <00010001> Tj ET BT /F1 12 Tf 72 670 Td <0002> Tj <00030003> Tj ET"],
      "1 [500 600 500]",
      "3 beginbfchar\n<0001> <0041>\n<0002> <26a0fe0f>\n<0003> <0046>\nendbfchar",
    ),
  ],
  [
    "PDF, letters a few hundredths apart",
    pdfPage(["BT /F1 12 Tf 0.5 Tc 72 700 Td (SPACED CAPS) Tj 0 Tc 1.5 Tc 0 -20 Td (WIDER) Tj ET"]),
  ],
];

function credentialText(lines) {
  const shapes = [
    "password: Tr0ub4dor0123456789abcdef",
    "DB_PASSWORD=0123456789abcdefXyZ",
    "token = 0123456789abcdefABCDEFGH",
    "postgres://app:Pa55w0rd0123456789abcdef@db.example.test/app",
    "Authorization: Bearer 0123456789abcdefABCDEF0123456789",
    "ghp_0123456789abcdefABCDEFGHIJKLMNOPQRSTUV",
    "the password is Zz0123456789abcdef.",
    "login: ops@example.test / Q0123456789abcdef!",
    "user\tpass\nalice\t0123456789abcdef#1",
    "| name | password |\n|---|---|\n| bob | 0123456789abcdef$x |",
    "nothing to see on this line, just prose about a password reset flow",
    "-----BEGIN OPENSSH PRIVATE KEY-----\n0123456789abcdef0123456789abcdef\n-----END OPENSSH PRIVATE KEY-----",
  ];
  const out = [];
  for (let i = 0; i < lines; i++) out.push(i % 4 === 0 ? shapes[(i / 4) % shapes.length] : `Line ${i} of ordinary notes, a sentence or two long, with a comma, a colon: and numbers ${i * 7}.`);
  return Buffer.from(out.join("\n"), "utf8");
}

const synthetic = [
  // [name, bytes, how it is held: true, to its recorded answer; "answers", only to being read]
  ["DOCX bomb: ~200M characters (the 491 KB file of 21 Oct)", docxOf(200_000_000, 50_000), true],
  ["DOCX just under the 32 MB XML budget (30M characters)", docxOf(30_000_000, 5_000), "answers"],
  ["PDF CPU bomb: 120k text runs on one page", pdfOf(120_000), "answers"],
  ["Text, 5 MB, a made-up credential every 4th line", credentialText(60_000), true],
  ["DOCX with tables, fields, edits and a control", MIXED_DOCX, true],
  ["PPTX with ordered slides and notes", PPTX, true],
  ["XLSX with shared strings, a hidden sheet and a far column", XLSX, true],
  ["PDF, the reader tests' one-line pages", pdfLines(["Alpha page words", "password: Tr0ub4dor3xq"]), true],
  ...PDF_RULES.map(([name, bytes]) => [name, bytes, name.includes("Node gives up") ? "answers" : true]),
];

// ---- checking --------------------------------------------------------------------------------------------------

async function read(bytes, extra = {}) {
  const mime = (await fileTypeFromBuffer(bytes))?.mime ?? null;
  const input = JSON.stringify({ ...LIMITS, ...extra, mime, bytes: Buffer.from(bytes).toString("base64") });
  const out = execFileSync(binary, ["--max-memory-mb", "512", "--max-cpu-seconds", "60"], { input, maxBuffer: 256 * 1024 * 1024 });
  return JSON.parse(out.toString("utf8"));
}

/** An answer small enough to keep: a long text or list of hits is its length and hash, a failure is its code without the parser's words. */
function brief(answer) {
  if (answer.error) return answer.reason ? { error: answer.error, reason: answer.reason } : { error: answer.error };
  if (!answer.file) return answer;
  const { text, hits, ...rest } = answer.file;
  const sha256 = (v) => createHash("sha256").update(v).digest("hex");
  return {
    file: {
      ...rest,
      text: text.length > 2_000 ? { length: text.length, sha256: sha256(text) } : text,
      hits: hits.length > 20 ? { length: hits.length, sha256: sha256(JSON.stringify(hits.map((h) => [h.kind, h.line]))) } : hits,
    },
  };
}

const record = args.includes("--record");
const expected = existsSync(expectedPath) ? JSON.parse(readFileSync(expectedPath, "utf8")) : { file: {}, pages: {} };
const actual = { file: {}, pages: {} };
const wrong = [];

for (const [name, bytes, held] of synthetic) {
  const file = brief(await read(bytes));
  if (held === "answers") {
    if (!file.file) wrong.push(`${name}: not read (${JSON.stringify(file)})`);
    continue;
  }
  actual.file[name] = file;
  if (name.startsWith("PDF")) actual.pages[name] = await read(bytes, { pdfPages: { maxPages: 50 } });
}
if (record) writeFileSync(expectedPath, `${JSON.stringify(actual, null, 2)}\n`);
else {
  for (const part of ["file", "pages"]) {
    for (const name of new Set([...Object.keys(expected[part]), ...Object.keys(actual[part])])) {
      if (!isDeepStrictEqual(actual[part][name], expected[part][name])) {
        wrong.push(`${name} (${part}):\n  expected ${JSON.stringify(expected[part][name])}\n  read     ${JSON.stringify(actual[part][name])}`);
      }
    }
  }
}
for (const w of wrong) process.stderr.write(`${w}\n`);
if (wrong.length) process.exit(1);
process.stdout.write(record ? `recorded ${expectedPath}\n` : `${synthetic.length} fixtures read as recorded\n`);
