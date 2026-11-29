import { Worker } from "node:worker_threads";
import path from "node:path";
import { AppError } from "@/lib/errors";
import type { ExtractedPage, ImportKnowledgeInput, KnowledgeChunk } from "./types";

function invalid(message: string): AppError {
  return new AppError("invalid_knowledge", 400, message);
}

async function extractPdf(bytes: Uint8Array): Promise<ExtractedPage[]> {
  // A filesystem path also works in the Next server bundle; tracing includes
  // this worker and its external PDF.js dependency in production output.
  // The object envelope preserves the typed bytes when a runtime adds worker metadata.
  const worker = new Worker(path.join(process.cwd(), "lib/knowledge/pdf-worker.mjs"), {
    workerData: { bytes: new Uint8Array(bytes) }, resourceLimits: { maxOldGenerationSizeMb: 128 },
    stdout: true, stderr: true,
    // The worker imports the shared extractor as TypeScript source. Node strips the types itself from 22.18; the flag
    // makes that true for the 22.6 to 22.17 images too, and is a no-op after.
    execArgv: ["--experimental-strip-types"],
  });
  // Drain and discard any diagnostics emitted before the worker silences console.
  worker.stdout.resume();
  worker.stderr.resume();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<ExtractedPage[]>((resolve, reject) => {
      timer = setTimeout(() => reject(invalid("PDF extraction exceeded the 20-second limit.")), 20_000);
      worker.once("error", () => reject(invalid("PDF could not be read within the extraction limits.")));
      worker.once("exit", () => reject(invalid("PDF extraction stopped before completion.")));
      worker.once("message", (result: { pages?: ExtractedPage[]; error?: string }) => {
        const errors: Record<string, string> = {
          password: "Password-protected PDFs are not supported.", page_limit: "PDFs must have at most 50 pages.",
          text_limit: "Extracted text must have at most 200,000 characters.", invalid_pdf: "Upload a valid text-based PDF.",
        };
        if (result.pages) resolve(result.pages);
        else reject(invalid(errors[result.error ?? ""] ?? "PDF extraction failed."));
      });
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

export async function extractKnowledge(input: Pick<ImportKnowledgeInput, "filename" | "mediaType" | "bytes">): Promise<ExtractedPage[]> {
  if (input.bytes.byteLength < 1 || input.bytes.byteLength > 5 * 1024 * 1024) {
    throw invalid("Upload a non-empty file of at most 5 MB.");
  }
  const extension = path.extname(input.filename).toLowerCase();
  const pdf = extension === ".pdf" && input.mediaType === "application/pdf";
  // Browsers/OSes commonly report "" or "application/octet-stream" for .md (and
  // sometimes .txt) when the extension isn't registered in their MIME database
  // (a longstanding Windows issue); trust the extension in that case since the
  // real safety checks below (UTF-8 decode, binary/control-char rejection) are
  // independent of mediaType anyway.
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
