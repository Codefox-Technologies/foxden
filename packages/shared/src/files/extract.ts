import { fileTypeFromBuffer } from "file-type";
import { extractText as extractPdfText, getDocumentProxy } from "unpdf";
import { DOCX_XML_BUDGET, OFFICE_KINDS, OfficeTooLarge, docxInflation, officeText, type OfficeKind } from "./office.ts";

/**
 * Plain text out of a document's bytes, typed from the bytes alone (Pampas,
 * Fennec).
 *
 * Lifted from Pampas (`lib/ai/extract.ts`) when Fennec's client
 * documents became its second user. Pampas reads the text into a prompt, so it
 * caps it; Fennec keeps every character of a long audit in the database and
 * reads it back a window at a time, so the cap is now the caller's choice
 * (`maxChars`) rather than a property of extraction. With no `maxChars` the
 * text comes back whole.
 *
 * The type is sniffed from the bytes, never taken from a file name or a
 * client's content type: a name is whatever the uploader typed. Unknown bytes
 * are read as UTF-8 text, which is what Markdown, JSON and plain text are.
 * Scanned PDFs yield no text; nothing here does OCR.
 */

/** The default refusal before any parser sees the bytes; a caller may raise it. */
export const EXTRACT_MAX_INPUT_BYTES = 10 * 1024 * 1024;

export interface ExtractedDocument {
  text: string;
  kind: "text" | "pdf" | "docx";
  /** True only when the caller passed `maxChars` and the text was longer. */
  truncated: boolean;
  /** The type sniffed from the bytes; null for a string or bytes nothing recognised. */
  mime: string | null;
}

export interface ExtractError {
  error: "document_too_large";
}

export interface ExtractOptions {
  /** Refuse bytes longer than this before sniffing or parsing. Default `EXTRACT_MAX_INPUT_BYTES`. */
  maxInputBytes?: number;
  /** Cut the text to this many characters. Absent: the text in full. */
  maxChars?: number;
}

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function shaped(text: string, kind: ExtractedDocument["kind"], mime: string | null, maxChars?: number): ExtractedDocument {
  const truncated = maxChars !== undefined && text.length > maxChars;
  return { text: truncated ? text.slice(0, maxChars) : text, kind, truncated, mime };
}

/** Extracts plain text based only on the bytes' sniffed type. */
export async function extractDocumentText(
  input: string | Uint8Array,
  opts: ExtractOptions = {},
): Promise<ExtractedDocument | ExtractError> {
  const { maxChars } = opts;
  if (typeof input === "string") return shaped(input, "text", null, maxChars);

  const bytes = Buffer.from(input);
  if (bytes.byteLength > (opts.maxInputBytes ?? EXTRACT_MAX_INPUT_BYTES)) return { error: "document_too_large" };
  return extractSniffed(bytes, await fileTypeFromBuffer(bytes), maxChars);
}

/** What `extractFileText` reads: `extractDocumentText`'s kinds, a deck and a workbook. */
export interface ExtractedFile extends Omit<ExtractedDocument, "kind"> {
  kind: ExtractedDocument["kind"] | OfficeKind;
}

/**
 * `extractDocumentText`, and a PowerPoint deck's or an Excel workbook's text besides (
 * Library's files agents can read; `office.ts`). The reader's process (`read-document.worker.ts`)
 * calls this. `extractDocumentText` keeps its three kinds, which Pampas reads into a prompt as they are.
 */
export async function extractFileText(input: Uint8Array, opts: ExtractOptions = {}): Promise<ExtractedFile | ExtractError> {
  const bytes = Buffer.from(input);
  if (bytes.byteLength > (opts.maxInputBytes ?? EXTRACT_MAX_INPUT_BYTES)) return { error: "document_too_large" };
  const sniffed = await fileTypeFromBuffer(bytes);
  const office = sniffed ? OFFICE_KINDS[sniffed.mime] : undefined;
  if (!office) return extractSniffed(bytes, sniffed, opts.maxChars);
  try {
    const read = officeText(bytes, office, opts.maxChars);
    return { text: read.text, kind: office, truncated: read.truncated, mime: sniffed!.mime };
  } catch (err) {
    if (err instanceof OfficeTooLarge) return { error: "document_too_large" };
    throw err;
  }
}

async function extractSniffed(bytes: Buffer, sniffed: { mime: string } | undefined, maxChars?: number): Promise<ExtractedDocument | ExtractError> {
  if (sniffed?.mime === "application/pdf") {
    const extracted = await extractPdfText(new Uint8Array(bytes), { mergePages: true });
    return shaped(extracted.text, "pdf", sniffed.mime, maxChars);
  }
  if (sniffed?.mime === DOCX_MIME) {
    // Loaded only for a DOCX: it is most of the cost of starting
    // Fennec's reading worker, which starts once per document.
    // A DOCX is a zip, and Mammoth inflates it with no budget: measure every part first and refuse a bomb.
    // A zip that cannot be measured is not handed to Mammoth either; it fails as unreadable (the throw a
    // damaged file gets from any parser here, which `readDocument` answers as `unreadable`), never as too large.
    const measured = docxInflation(bytes, DOCX_XML_BUDGET);
    if (measured === "too_large") return { error: "document_too_large" };
    if (measured === "unreadable") throw new Error("not a DOCX this can measure: a compression it does not read, or a damaged or inconsistent zip");
    const { default: mammoth } = await import("mammoth");
    const extracted = await mammoth.extractRawText({ buffer: bytes });
    return shaped(extracted.value, "docx", sniffed.mime, maxChars);
  }
  return shaped(bytes.toString("utf8"), "text", sniffed?.mime ?? null, maxChars);
}

export interface PdfPage {
  /** 1-based, as a reader counts them. */
  page: number;
  text: string;
}

export type PdfPagesError = "password" | "page_limit" | "text_limit" | "invalid_pdf";

export interface PdfPagesOptions {
  /** Refuse a document with more pages than this, before reading any. Default 50. */
  maxPages?: number;
  /** Refuse a document whose text, summed over its pages, is longer than this; reading stops at the run that crosses it. Default 200,000. */
  maxChars?: number;
}

/**
 * The text of a PDF one page at a time, for a caller that cites pages (Communications' knowledge import).
 * Same parser as {@link extractDocumentText}, but the pages stay apart and the limits are refusals, not a cut:
 * a knowledge source silently truncated is a source that answers from half a document. A failure is one fixed
 * code, never the parser's message or a fragment of the document (the bytes are a stranger's).
 *
 * Reading never reaches outside the bytes: no font fetch, no generated font code (`isEvalSupported`), no XFA.
 * This function isolates nothing itself; the caller runs it where a hostile file can be killed
 * (Communications: a worker thread with a heap limit and a deadline). Runs are joined as PDF.js reports them: a
 * space between runs, a newline after a run that ends its line.
 */
export async function extractPdfPages(
  bytes: Uint8Array,
  opts: PdfPagesOptions = {},
): Promise<{ pages: PdfPage[] } | { error: PdfPagesError }> {
  const maxPages = opts.maxPages ?? 50;
  const maxChars = opts.maxChars ?? 200_000;
  let document: Awaited<ReturnType<typeof getDocumentProxy>> | undefined;
  try {
    document = await getDocumentProxy(new Uint8Array(bytes), {
      verbosity: 0,
      isEvalSupported: false,
      disableFontFace: true,
      useSystemFonts: false,
      useWorkerFetch: false,
      enableXfa: false,
      disableAutoFetch: true,
      disableStream: true,
      disableRange: true,
      stopAtErrors: true,
      // The declared options type predates some of these flags; PDF.js reads them all.
    } as Parameters<typeof getDocumentProxy>[1]);
    if (document.numPages > maxPages) return { error: "page_limit" };
    let length = 0;
    const pages: PdfPage[] = [];
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      let text = "";
      let separator = "";
      try {
        const content = await page.getTextContent();
        for (const item of content.items) {
          if (!("str" in item)) continue;
          const part = `${text ? separator : ""}${item.str}`;
          separator = item.hasEOL ? "\n" : " ";
          length += part.length;
          if (length > maxChars) return { error: "text_limit" };
          text += part;
        }
      } finally {
        page.cleanup();
      }
      pages.push({ page: number, text: text.trim() });
    }
    return { pages };
  } catch (error) {
    return { error: (error as { name?: string })?.name === "PasswordException" ? "password" : "invalid_pdf" };
  } finally {
    await document?.loadingTask.destroy().catch(() => {});
  }
}
