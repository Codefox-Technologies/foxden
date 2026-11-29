import JSZip from "jszip";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EXTRACT_MAX_INPUT_BYTES, extractDocumentText } from "../src/files/extract.ts";

/**
 * The dispatch, with the parsers mocked: which parser runs is decided by the
 * sniffed bytes alone, and the cap is the caller's. `files-extract-real.test.ts`
 * runs the real parsers on a real PDF.
 */

const extractPdfText = vi.hoisted(() => vi.fn());
const extractRawText = vi.hoisted(() => vi.fn());
const sniff = vi.hoisted(() => vi.fn());

vi.mock("file-type", () => ({ fileTypeFromBuffer: sniff }));
vi.mock("unpdf", () => ({ extractText: extractPdfText }));
vi.mock("mammoth", () => ({ default: { extractRawText } }));

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** A zip whose central directory says its parts are compressed with `method`, a way this reader does not inflate. */
async function zipClaimingMethod(method: number): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("word/document.xml", "<w:document/>");
  const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "STORE" });
  for (let at = 0; at + 4 <= bytes.length; at++) if (bytes.readUInt32LE(at) === 0x02014b50) bytes.writeUInt16LE(method, at + 10);
  return bytes;
}

beforeEach(() => {
  sniff.mockReset();
  extractPdfText.mockReset();
  extractRawText.mockReset();
});

describe("extractDocumentText", () => {
  it("passes pasted text, Markdown and JSON through as plain text", async () => {
    for (const text of ["Pasted notes", "# Intake\n\nCollect goals", '{"fields":["email"]}']) {
      await expect(extractDocumentText(text)).resolves.toEqual({ text, kind: "text", truncated: false, mime: null });
    }
    expect(sniff).not.toHaveBeenCalled();
  });

  it("refuses bytes sniffed as a DOCX that are not a zip it can measure, instead of handing them to Mammoth, as unreadable rather than too large", async () => {
    sniff.mockResolvedValue({ ext: "docx", mime: DOCX });
    await expect(extractDocumentText(Buffer.from("not a zip at all"))).rejects.toThrow(/not a DOCX this can measure/);
    // A zip, but one whose parts are compressed in a way the measuring reader does not inflate (bzip2 here).
    await expect(extractDocumentText(await zipClaimingMethod(12))).rejects.toThrow(/not a DOCX this can measure/);
    expect(extractRawText).not.toHaveBeenCalled();
  });

  it("reads bytes of a type it does not parse as UTF-8 text, keeping the sniffed type", async () => {
    sniff.mockResolvedValue({ ext: "png", mime: "image/png" });
    const result = await extractDocumentText(Buffer.from("\u0089PNG"));
    expect(result).toMatchObject({ kind: "text", mime: "image/png", truncated: false });
    expect(extractPdfText).not.toHaveBeenCalled();
  });

  it("refuses a buffer over the default byte cap before any parser or sniffer runs", async () => {
    const oversized = Buffer.alloc(EXTRACT_MAX_INPUT_BYTES + 1, 0x61);

    await expect(extractDocumentText(oversized)).resolves.toEqual({ error: "document_too_large" });
    expect(sniff).not.toHaveBeenCalled();
    expect(extractPdfText).not.toHaveBeenCalled();
    expect(extractRawText).not.toHaveBeenCalled();
  });

  it("returns a long text whole when no maxChars is given (a 140,000-character audit is kept to its end)", async () => {
    sniff.mockResolvedValue(undefined);
    const input = `${"x".repeat(139_990)}THE END.`;
    const result = await extractDocumentText(Buffer.from(input));
    expect(result).toEqual({ text: input, kind: "text", truncated: false, mime: null });
    expect(await extractDocumentText(input)).toEqual({ text: input, kind: "text", truncated: false, mime: null });
  });

  it("cuts to maxChars only when the caller asks, and says so", async () => {
    sniff.mockResolvedValue(undefined);
    const input = "x".repeat(60_001);

    await expect(extractDocumentText(Buffer.from(input), { maxChars: 60_000 })).resolves.toEqual({
      text: "x".repeat(60_000),
      kind: "text",
      truncated: true,
      mime: null,
    });
    await expect(extractDocumentText("y".repeat(11), { maxChars: 10 })).resolves.toMatchObject({
      text: "y".repeat(10),
      truncated: true,
    });
    await expect(extractDocumentText("short", { maxChars: 10 })).resolves.toMatchObject({ text: "short", truncated: false });
  });
});
