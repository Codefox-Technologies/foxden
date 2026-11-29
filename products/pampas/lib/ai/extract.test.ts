import JSZip from "jszip";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EXTRACT_MAX_CHARS, EXTRACT_MAX_INPUT_BYTES, extractDocumentText } from "./extract";

const extractPdfText = vi.hoisted(() => vi.fn());
const extractRawText = vi.hoisted(() => vi.fn());
const sniff = vi.hoisted(() => vi.fn());

vi.mock("file-type", () => ({ fileTypeFromBuffer: sniff }));
vi.mock("unpdf", () => ({ extractText: extractPdfText }));
vi.mock("mammoth", () => ({ default: { extractRawText } }));

beforeEach(() => {
  sniff.mockReset();
  extractPdfText.mockReset();
  extractRawText.mockReset();
});

describe("extractDocumentText", () => {
  it("passes pasted text, Markdown and JSON through as plain text", async () => {
    for (const text of ["Pasted notes", "# Intake\n\nCollect goals", '{"fields":["email"]}']) {
      await expect(extractDocumentText(text)).resolves.toEqual({
        text,
        kind: "text",
        truncated: false,
      });
    }
    expect(sniff).not.toHaveBeenCalled();
  });

  it("dispatches sniffed PDF bytes through unpdf", async () => {
    sniff.mockResolvedValue({ ext: "pdf", mime: "application/pdf" });
    extractPdfText.mockResolvedValue({ totalPages: 2, text: "PDF plain text" });

    await expect(extractDocumentText(Buffer.from("not named.pdf"))).resolves.toEqual({
      text: "PDF plain text",
      kind: "pdf",
      truncated: false,
    });
    expect(extractPdfText).toHaveBeenCalledWith(expect.any(Uint8Array), { mergePages: true });
    expect(extractRawText).not.toHaveBeenCalled();
  });

  it("dispatches sniffed DOCX bytes through Mammoth's raw-text extractor", async () => {
    sniff.mockResolvedValue({
      ext: "docx",
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    extractRawText.mockResolvedValue({ value: "Word plain text", messages: [] });

    // A real (tiny) zip, since the shared reader measures a DOCX's XML before Mammoth sees it.
    const zip = new JSZip();
    zip.file("word/document.xml", "<w:document/>");
    const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    await expect(extractDocumentText(bytes)).resolves.toEqual({
      text: "Word plain text",
      kind: "docx",
      truncated: false,
    });
    expect(extractRawText).toHaveBeenCalledWith({ buffer: expect.any(Buffer) });
    expect(extractPdfText).not.toHaveBeenCalled();
  });

  it("refuses bytes sniffed as a DOCX that are not a zip, instead of handing them to Mammoth, as unreadable rather than too large", async () => {
    sniff.mockResolvedValue({
      ext: "docx",
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    await expect(extractDocumentText(Buffer.from("not a zip at all"))).rejects.toThrow(/not a DOCX this can measure/);
    expect(extractRawText).not.toHaveBeenCalled();
  });

  it("refuses a buffer over the byte cap before any parser or sniffer runs", async () => {
    const oversized = Buffer.alloc(EXTRACT_MAX_INPUT_BYTES + 1, 0x61);

    await expect(extractDocumentText(oversized)).resolves.toEqual({ error: "document_too_large" });
    expect(sniff).not.toHaveBeenCalled();
    expect(extractPdfText).not.toHaveBeenCalled();
    expect(extractRawText).not.toHaveBeenCalled();
  });

  it("treats unknown bytes as UTF-8 text and caps every result", async () => {
    sniff.mockResolvedValue(undefined);
    const input = "x".repeat(EXTRACT_MAX_CHARS + 1);

    await expect(extractDocumentText(Buffer.from(input))).resolves.toEqual({
      text: "x".repeat(EXTRACT_MAX_CHARS),
      kind: "text",
      truncated: true,
    });
  });
});
