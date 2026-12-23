import path from "node:path";
import { readDocument, type PdfPagesError } from "@codefox/shared/files/read-document.ts";
import { AppError } from "@/lib/errors";
import type { ExtractedPage, ImportKnowledgeInput, KnowledgeChunk } from "./types";

/** The largest upload, a PDF or text. */
const MAX_BYTES = 5 * 1024 * 1024;

function invalid(message: string): AppError {
  return new AppError("invalid_knowledge", 400, message);
}

const PDF_ERRORS: Record<PdfPagesError, string> = {
  password: "Password-protected PDFs are not supported.", page_limit: "PDFs must have at most 50 pages.",
  text_limit: "Extracted text must have at most 200,000 characters.", invalid_pdf: "Upload a valid text-based PDF.",
};

/** The PDF's pages from the suite's reader, in a process of its own: a refusal is one fixed sentence, never the parser's words. */
async function extractPdf(bytes: Uint8Array): Promise<ExtractedPage[]> {
  const read = await readDocument({ bytes }, { maxInputBytes: MAX_BYTES, maxChars: 200_000, timeoutMs: 20_000, pdfPages: { maxPages: 50 } });
  if ("error" in read) {
    if (read.error === "unreadable" && read.reason === "crashed") console.error(`[knowledge] ${read.detail ?? "the document reader failed"}`);
    if (read.error === "unreadable" && read.reason === "timeout") throw invalid("PDF extraction exceeded the 20-second limit.");
    throw invalid("PDF could not be read within the extraction limits.");
  }
  const pdf = read.pdf!;
  if ("error" in pdf) throw invalid(PDF_ERRORS[pdf.error]);
  return pdf.pages.map(({ page, text }) => ({ page, text }));
}

export async function extractKnowledge(input: Pick<ImportKnowledgeInput, "filename" | "mediaType" | "bytes">): Promise<ExtractedPage[]> {
  if (input.bytes.byteLength < 1 || input.bytes.byteLength > MAX_BYTES) {
    throw invalid("Upload a non-empty file of at most 5 MB.");
  }
  const extension = path.extname(input.filename).toLowerCase();
  const pdf = extension === ".pdf" && input.mediaType === "application/pdf";
  // Browsers often report "" or "application/octet-stream" for .md and .txt when the extension is not registered
  // (common on Windows), so trust the extension then. The real safety checks below do not depend on mediaType.
  const unknownType = input.mediaType === "" || input.mediaType === "application/octet-stream";
  const text = (extension === ".txt" && (input.mediaType === "text/plain" || unknownType)) ||
    (extension === ".md" && (["text/plain", "text/markdown"].includes(input.mediaType) || unknownType));
  if (!pdf && !text) throw invalid("Upload a UTF-8 .txt, .md, or text-based .pdf with its matching media type.");
  let pages: ExtractedPage[];
  if (pdf) {
    if (!Buffer.from(input.bytes.subarray(0, 8)).toString("ascii").match(/^%PDF-\d\.\d/)) throw invalid("The file is not a valid PDF.");
    pages = await extractPdf(input.bytes);
  } else {
    let decoded: string;
    try { decoded = new TextDecoder("utf-8", { fatal: true }).decode(input.bytes); }
    catch { throw invalid("Text files must use valid UTF-8 encoding."); }
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(decoded) || decoded.startsWith("%PDF-")) {
      throw invalid("The file contains binary content; upload plain UTF-8 text.");
    }
    pages = [{ page: null, text: decoded }];
  }
  if (pages.reduce((sum, page) => sum + page.text.length, 0) > 200_000) throw invalid("Extracted text must have at most 200,000 characters.");
  if (!pages.some((page) => page.text.trim())) throw invalid("No readable text was found. Image-only PDFs require text extraction before upload.");
  return pages;
}

export function chunkKnowledge(pages: ExtractedPage[]): Omit<KnowledgeChunk, "id" | "versionId">[] {
  const chunks: Omit<KnowledgeChunk, "id" | "versionId">[] = [];
  for (const page of pages) {
    // Keep nominal overlap positions, moving split pairs back by one unit.
    const boundary = (index: number) => index > 0 && /[\uD800-\uDBFF]/.test(page.text[index - 1] ?? "") && /[\uDC00-\uDFFF]/.test(page.text[index] ?? "") ? index - 1 : index;
    for (let offset = 0; offset < page.text.length; offset += 1050) {
      const start = boundary(offset);
      const end = boundary(Math.min(start + 1200, page.text.length));
      const text = page.text.slice(start, end);
      if (text.trim()) chunks.push({ ordinal: chunks.length, page: page.page, text });
      if (end >= page.text.length) break;
    }
  }
  return chunks;
}
