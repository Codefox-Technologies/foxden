import { createHash, randomBytes } from "node:crypto";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
} from "@cantoo/pdf-lib";
import { TsaError } from "./tsa";

/**
 * DocTimeStamp incremental appender (spec §6 step 8): append ONE RFC
 * 3161 document timestamp to a sealed PDF as a hand-written incremental
 * update — the revision-1 bytes stay byte-identical (Task 11's EU DSS
 * fixture validates this). We control revision 1 (pdf-lib classic-xref
 * output via sealPdf), so the structure is read with pdf-lib and the
 * update section is emitted directly:
 *
 *   sealedBytes + "\n"
 *   N 0 obj     — DocTimeStamp signature dict (/ByteRange + /Contents holes)
 *   N+1 0 obj   — its invisible widget annotation
 *   A 0 obj     — updated AcroForm (widget in /Fields, /SigFlags 3)
 *   P 0 obj     — updated page 1 (widget in /Annots)
 *   xref …      — subsections for exactly those four object numbers
 *   trailer << /Size N+2 /Root … /Prev <old startxref> /ID [old fresh] >>
 *   startxref … %%EOF
 *
 * The /Contents hole is 32768 hex chars (16 KB; TSTs run 4–6 KB). A TST
 * larger than the hole throws TsaError — never truncate.
 */

const CONTENTS_HEX_CHARS = 32768;
const BYTERANGE_HOLE = `[0 ${"0".repeat(10)} ${"0".repeat(10)} ${"0".repeat(10)}]`;

function pad10(n: number): string {
  return String(n).padStart(10, "0");
}

/** Resolve a dict entry that MUST be a direct PDFArray (sealPdf output). */
function directArray(dict: PDFDict, key: string): PDFArray {
  const value = dict.get(PDFName.of(key));
  if (!(value instanceof PDFArray)) {
    throw new Error(`expected direct /${key} array in sealed revision (got ${String(value)})`);
  }
  return value;
}

export async function appendDocTimeStamp(
  sealedBytes: Buffer,
  getTst: (digest: Buffer) => Promise<{ tst: Buffer; tsaUrl: string; genTime: Date }>,
): Promise<{ bytes: Buffer; tsaUrl: string; genTime: Date }> {
  const doc = await PDFDocument.load(sealedBytes, { updateMetadata: false });
  const ctx = doc.context;

  // Revision 1's xref offset, from the file tail.
  const tailMatch = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(
    sealedBytes.subarray(-256).toString("latin1"),
  );
  if (!tailMatch) throw new Error("sealed bytes carry no trailing startxref");
  const prevStartXref = Number(tailMatch[1]);

  const rootRef = ctx.trailerInfo.Root;
  if (!(rootRef instanceof PDFRef)) throw new Error("sealed revision has no /Root reference");
  const acroFormRef = doc.catalog.get(PDFName.of("AcroForm"));
  if (!(acroFormRef instanceof PDFRef)) {
    // sealPdf's placeholder always registers the AcroForm as an indirect
    // object; a direct dict would force rewriting the catalog instead.
    throw new Error("expected indirect /AcroForm in sealed revision");
  }
  const acroForm = ctx.lookup(acroFormRef, PDFDict);
  const page = doc.getPage(0);

  // N = revision 1's /Size (pdf-lib numbers objects densely from 1).
  const size = ctx.largestObjectNumber + 1;
  const sigRef = PDFRef.of(size);
  const widgetRef = PDFRef.of(size + 1);

  // Updated AcroForm: widget appended to /Fields, /SigFlags 3.
  const acroFormClone = acroForm.clone(ctx);
  const fields = directArray(acroForm, "Fields").clone(ctx);
  fields.push(widgetRef);
  acroFormClone.set(PDFName.of("Fields"), fields);
  acroFormClone.set(PDFName.of("SigFlags"), PDFNumber.of(3));

  // Updated page: widget appended to /Annots.
  const pageClone = page.node.clone(ctx);
  const annots = directArray(page.node, "Annots").clone(ctx);
  annots.push(widgetRef);
  pageClone.set(PDFName.of("Annots"), annots);

  // The signature dict is a fixed-width template: the ByteRange decimals
  // (10-digit zero-padded) and the /Contents hex hole are patched in
  // place, so no offset shifts after assembly.
  const sigBody =
    `${sigRef.objectNumber} 0 obj\n` +
    `<<\n/Type /DocTimeStamp\n/Filter /Adobe.PPKLite\n/SubFilter /ETSI.RFC3161\n` +
    `/ByteRange ${BYTERANGE_HOLE}\n/Contents <${"0".repeat(CONTENTS_HEX_CHARS)}>\n>>\n` +
    `endobj\n`;
  const widgetBody =
    `${widgetRef.objectNumber} 0 obj\n` +
    `<<\n/Type /Annot\n/Subtype /Widget\n/FT /Sig\n/Rect [0 0 0 0]\n/F 132\n` +
    `/T (CorsacTimestamp)\n/V ${sigRef}\n/P ${page.ref}\n>>\n` +
    `endobj\n`;

  // Assemble the update section, tracking each object's absolute offset.
  let cursor = sealedBytes.length + 1; // + the "\n" separator
  const chunks: string[] = [];
  const offsets = new Map<number, number>();
  const addObject = (num: number, body: string) => {
    offsets.set(num, cursor);
    chunks.push(body);
    cursor += body.length;
  };
  addObject(sigRef.objectNumber, sigBody);
  addObject(widgetRef.objectNumber, widgetBody);
  addObject(acroFormRef.objectNumber, `${acroFormRef.objectNumber} 0 obj\n${acroFormClone.toString()}\nendobj\n`);
  addObject(page.ref.objectNumber, `${page.ref.objectNumber} 0 obj\n${pageClone.toString()}\nendobj\n`);

  // Classic xref section: contiguous object numbers grouped into
  // subsections, entries in pdf-lib's own format (20 bytes each).
  const xrefOffset = cursor;
  const numbers = [...offsets.keys()].sort((a, b) => a - b);
  let xref = "xref\n";
  for (let i = 0; i < numbers.length; ) {
    let j = i;
    while (j + 1 < numbers.length && numbers[j + 1] === numbers[j]! + 1) j++;
    xref += `${numbers[i]} ${j - i + 1}\n`;
    for (let k = i; k <= j; k++) xref += `${pad10(offsets.get(numbers[k]!)!)} 00000 n \n`;
    i = j + 1;
  }

  // /ID: keep revision 1's first half when present, fresh second half.
  const oldId = ctx.trailerInfo.ID;
  const firstId =
    oldId instanceof PDFArray && oldId.get(0) instanceof PDFHexString
      ? oldId.get(0)!.toString()
      : `<${randomBytes(16).toString("hex").toUpperCase()}>`;
  const secondId = `<${randomBytes(16).toString("hex").toUpperCase()}>`;

  const trailer =
    `trailer\n<< /Size ${size + 2} /Root ${rootRef} /Prev ${prevStartXref} ` +
    `/ID [${firstId} ${secondId}] >>\n` +
    `startxref\n${xrefOffset}\n%%EOF`;

  const out = Buffer.concat([
    sealedBytes,
    Buffer.from(`\n${chunks.join("")}${xref}${trailer}`, "latin1"),
  ]);

  // ByteRange: whole file minus only this signature's /Contents hole
  // (angle brackets included).
  const sigOffset = offsets.get(sigRef.objectNumber)!;
  const holeStart = sigOffset + sigBody.indexOf("/Contents <") + "/Contents ".length;
  const holeEnd = holeStart + CONTENTS_HEX_CHARS + 2;
  const byteRangePos = sigOffset + sigBody.indexOf(BYTERANGE_HOLE) + "[0 ".length;
  out.write(
    `${pad10(holeStart)} ${pad10(holeEnd)} ${pad10(out.length - holeEnd)}`,
    byteRangePos,
    "latin1",
  );

  const digest = createHash("sha256")
    .update(out.subarray(0, holeStart))
    .update(out.subarray(holeEnd))
    .digest();
  const { tst, tsaUrl, genTime } = await getTst(digest);
  if (tst.length * 2 > CONTENTS_HEX_CHARS) {
    throw new TsaError(
      `timestamp token (${tst.length} bytes) exceeds the ${CONTENTS_HEX_CHARS / 2}-byte /Contents hole`,
      tsaUrl,
    );
  }
  out.write(tst.toString("hex"), holeStart + 1, "latin1");

  return { bytes: out, tsaUrl, genTime };
}
