import { describe, expect, it } from "vitest";
import { extractDocumentText } from "../src/files/extract.ts";

/**
 * The real parsers, no mocks: a one-page PDF built here (so no binary fixture
 * is committed) is sniffed from its bytes and its text comes back, under a
 * name that says otherwise.
 */

/** A minimal, valid one-page PDF showing `line` in Helvetica, with a correct xref table. */
function onePagePdf(line: string): Uint8Array {
  const stream = `BT /F1 12 Tf 72 720 Td (${line}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((obj, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) body += `${String(at).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

describe("extractDocumentText with the real parsers", () => {
  it("sniffs a PDF from its bytes and reads its text", async () => {
    const result = await extractDocumentText(onePagePdf("Hosting stays in the client's own account"));
    expect(result).toMatchObject({ kind: "pdf", mime: "application/pdf", truncated: false });
    expect("text" in result && result.text).toContain("Hosting stays in the client");
  });

  it("reads Markdown bytes as text with no sniffed type", async () => {
    const result = await extractDocumentText(new TextEncoder().encode("# Brief\n\nWhat they sell."));
    expect(result).toEqual({ text: "# Brief\n\nWhat they sell.", kind: "text", truncated: false, mime: null });
  });
});
