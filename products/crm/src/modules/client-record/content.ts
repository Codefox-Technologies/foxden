import { createHash } from "node:crypto";
import { isUtf8 } from "node:buffer";
import path from "node:path";
import { readDocument, type ReadPart } from "@codefox/shared/files/read-document.ts";
import type { CredentialFinding, Extraction } from "@/db/schema";
import { RecordError } from "./errors";

/** The largest file or text one version holds: what the MCP and upload paths are sized for. */
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;

/**
 * The most text one version keeps (the risk review: a 491 KB
 * DOCX expanded to 203 million characters). Ten million characters is a
 * long book several times over; past it the text is cut and the version
 * says so, while the file itself is kept whole.
 */
const MAX_STORED_CHARS = 10_000_000;

/**
 * Where the reading worker is (`@codefox/shared/files/read-document`): beside
 * the shared package's source, which Fennec's image carries at
 * `packages/shared` under its working directory, as a checkout does through
 * the symlink. Named here because a Next bundle's own `import.meta.url` does
 * not point at the package.
 */
const READ_WORKER = path.join(process.cwd(), "packages", "shared", "src", "files", "read-document.worker.ts");

/** A version's content, ready to store: the bytes to keep (none for text given inline) and everything read from them. */
export interface PreparedContent {
  /** What goes in the store; null when the text was given inline and lives only in the database. */
  bytes: Buffer | null;
  contentType: string;
  fileName: string | null;
  sizeBytes: number;
  /** Over the file's bytes when there is a file, else over the text as given (before any redaction). */
  sha256: string;
  extraction: Extraction;
  /** The text to store: at most `MAX_STORED_CHARS`, each credential value replaced by a marker. */
  text: string;
  /** The text was cut at `MAX_STORED_CHARS`. */
  truncated: boolean;
  /** Why there is less text than the file holds, in a sentence; null when nothing is missing. */
  extractionNote: string | null;
  findings: CredentialFinding[];
}

export interface ContentInput {
  /** Text as given (Markdown or plain), kept exactly but for any credential in it. */
  text?: string | null;
  /** A file's bytes. */
  bytes?: Buffer | null;
  /** Shown and used for the download's name; with text, names what it is (notes.md). */
  fileName?: string | null;
  /** What the sender says it is: only ever a hint for text, never trusted for bytes. */
  contentType?: string | null;
}

/**
 * A file name for display and the download only: its last path part, with
 * anything a header or a page could misread replaced. Never a path on disk:
 * the store key is made of generated ids.
 */
export function safeFileName(name: string | null | undefined): string | null {
  const base = path.basename(String(name ?? "")).replace(/[^\w.\- ]/g, "_").replace(/\s+/g, " ").trim();
  return base ? base.slice(0, 200) : null;
}

const TEXT_TYPES = new Set(["text/plain", "text/markdown", "text/csv", "text/html", "application/json"]);

/** The type of text whose bytes nothing sniffed: what its name says, else what the client said when it is a text type, else plain. */
function textType(fileName: string | null, claimed: string | null | undefined): string {
  const ext = path.extname(fileName ?? "").toLowerCase();
  const byName: Record<string, string> = { ".md": "text/markdown", ".markdown": "text/markdown", ".csv": "text/csv", ".json": "application/json", ".html": "text/html", ".htm": "text/html", ".txt": "text/plain" };
  if (byName[ext]) return byName[ext]!;
  const said = (claimed ?? "").toLowerCase().split(";")[0]!.trim();
  return TEXT_TYPES.has(said) ? said : "text/plain";
}

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Read a document in the worker; overridable in a unit test that has no worker to run. */
export const reader = { read: readDocument };

const UNREADABLE: Record<string, string> = {
  memory: "Its text could not be read: reading it needed more memory than one document is allowed. The file is kept as it is.",
  timeout: "Its text could not be read in time. The file is kept as it is.",
  crashed: "Its text could not be read. The file is kept as it is.",
  parse: "Its text could not be read; the file may be damaged. The file is kept as it is.",
};

const cutNote = `The text stops at ${MAX_STORED_CHARS.toLocaleString("en-GB")} characters, the most one version keeps; the file is whole.`;

const fileFindings = (part: ReadPart | undefined): CredentialFinding[] => (part?.hits ?? []).map((h) => ({ ...h, in: "file" as const }));

/**
 * Read one version's content in a separate process with a heap ceiling and
 * deadline. A reader that exhausts its heap comes back without text:
 *
 * - Text given inline is kept as given, but for any value that looks like a
 *   credential, which is replaced by a marker.
 * - A file is typed from its bytes (never its name or the client's type), its
 *   text extracted where it has any (PDF, DOCX, plain text, Markdown, CSV,
 *   JSON, HTML) and kept to `MAX_STORED_CHARS`; anything else (an image, a
 *   deck, a scanned PDF) is kept with no text. A file whose reading runs out
 *   of memory or time is kept with no text and a note saying why.
 * - Both at once (a rendered page with the data it was made from): the file
 *   is kept and the text given is the version's text; the file's own text is
 *   scanned too, and a hit there is marked as the file's.
 *
 * The checksum is over the file's bytes whenever there is a file, else over
 * the text as given, so a caller can compare it to decide whether a re-save
 * is a new version.
 */
export async function prepareContent(input: ContentInput): Promise<PreparedContent> {
  const hasText = typeof input.text === "string" && input.text.trim().length > 0;
  const hasFile = !!input.bytes && input.bytes.length > 0;
  if (!hasText && !hasFile) {
    throw new RecordError(input.bytes ? "The file is empty." : "Send the document's text, or a file.");
  }
  if (hasFile && input.bytes!.length > MAX_DOCUMENT_BYTES) throw new RecordError("The file is over 25 MB, the most one version holds.");
  if (hasText && Buffer.byteLength(input.text!, "utf8") > MAX_DOCUMENT_BYTES) {
    throw new RecordError("The text is over 25 MB, the most one version holds.");
  }
  const fileName = safeFileName(input.fileName);
  const read = await reader.read(
    { ...(hasFile ? { bytes: input.bytes! } : {}), ...(hasText ? { text: input.text! } : {}) },
    { maxInputBytes: MAX_DOCUMENT_BYTES, maxChars: MAX_STORED_CHARS, keepFileText: !hasText, workerPath: READ_WORKER },
  );
  if ("error" in read && read.error === "document_too_large") throw new RecordError("The file is over 25 MB, the most one version holds.");
  // Text alone that cannot be read is refused: there is no file to keep instead. Only a
  // timeout is called one (a reader that could not start, missing a module,
  // was reported as "in time" and hid the cause); the server log names the cause.
  if ("error" in read && !hasFile) {
    console.warn(`[documents] could not read the text given: ${read.reason}${read.detail ? ` (${read.detail})` : ""}`);
    throw new RecordError(
      read.reason === "timeout" || read.reason === "memory"
        ? "That text could not be read in time: send a shorter one, or the file it came from."
        : "That text could not be read: the server's reader failed. Try again, or send the file it came from.",
    );
  }

  if (!hasFile) {
    const given = (read as { given: ReadPart }).given;
    return {
      bytes: null,
      contentType: textType(fileName, input.contentType ?? "text/markdown"),
      fileName,
      sizeBytes: Buffer.byteLength(input.text!, "utf8"),
      sha256: sha256(Buffer.from(input.text!, "utf8")),
      extraction: "given",
      text: given.text,
      truncated: given.truncated,
      extractionNote: given.truncated ? cutNote : null,
      findings: given.hits,
    };
  }

  const bytes = input.bytes!;
  const base = { bytes, fileName, sizeBytes: bytes.length, sha256: sha256(bytes) };
  if ("error" in read) {
    console.warn(`[documents] could not read the text of ${fileName ?? "a file"}: ${read.reason}${read.detail ? ` (${read.detail})` : ""}`);
    if (hasText) {
      throw new RecordError("That file could not be read to check it, so it was not saved with its text: send the file alone, or a smaller one.");
    }
    return { ...base, contentType: "application/octet-stream", extraction: "none", text: "", truncated: false, extractionNote: UNREADABLE[read.reason] ?? UNREADABLE.crashed!, findings: [] };
  }
  const file = read.file!;
  let extraction: Extraction = "none";
  let contentType = "application/octet-stream";
  let text = "";
  let truncated = false;
  if (file.kind === "pdf" || file.kind === "docx") {
    extraction = file.kind;
    contentType = file.mime ?? contentType;
    text = file.text;
    truncated = file.truncated;
  } else if (file.mime) {
    // Bytes something recognised that hold no text we read: an image, a deck, an archive.
    contentType = file.mime;
  } else if (isUtf8(bytes)) {
    extraction = "text";
    contentType = textType(fileName, input.contentType);
    text = file.text;
    truncated = file.truncated;
  }

  if (hasText) {
    const given = read.given!;
    return {
      ...base,
      contentType,
      extraction: "given",
      text: given.text,
      truncated: given.truncated,
      extractionNote: given.truncated ? cutNote : null,
      findings: [...given.hits, ...fileFindings(file)],
    };
  }
  return {
    ...base,
    contentType,
    extraction,
    text: extraction === "none" ? "" : text,
    truncated,
    extractionNote: truncated ? cutNote : null,
    findings: extraction === "none" ? [] : file.hits,
  };
}
