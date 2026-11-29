import { createHash } from "node:crypto";
import path from "node:path";
import { fileTypeFromBuffer } from "file-type";
import { readDocument, type ReadFailure as ReaderFailure } from "@codefox/shared/files/read-document.ts";

/**
 * What a file in the gateway's store is, and its words: the type sniffed from its bytes, a name that
 * is safe to keep and to send in a header, and the text `foxden_read_file` answers with.
 *
 * **The type comes from the bytes** (`file-type`'s magic numbers), never from a name or a client's
 * content type: a name is whatever the uploader typed. Bytes nothing recognises are text only when
 * they decode as UTF-8 with no NUL; then, and only then, a text subtype the name or the caller names
 * (CSV, Markdown, JSON that parses, HTML) is believed, since those formats carry no magic number and a
 * wrong text subtype costs nothing (every download is an attachment with `nosniff`). Anything else is
 * `application/octet-stream`.
 */

export const OCTET_STREAM = "application/octet-stream";

const TEXT_SUBTYPES: Record<string, string> = {
  csv: "text/csv",
  md: "text/markdown",
  markdown: "text/markdown",
  json: "application/json",
  html: "text/html",
  htm: "text/html",
  txt: "text/plain",
  tsv: "text/tab-separated-values",
};

const TEXT_MIMES = new Set(Object.values(TEXT_SUBTYPES));

/** Whether a stored type is one `foxden_read_file` returns as it is. */
export function isTextMime(mime: string): boolean {
  return TEXT_MIMES.has(mime) || mime.startsWith("text/") || mime === "application/xml" || mime === "image/svg+xml";
}

/** Whether these bytes read as text: valid UTF-8 with no NUL. */
export function looksLikeText(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** The type of `bytes`, from the bytes; see the module comment for the text formats. */
export async function sniffMime(bytes: Uint8Array, fileName: string, hint?: string): Promise<string> {
  const found = await fileTypeFromBuffer(bytes).catch(() => undefined);
  if (found) return found.mime;
  if (!looksLikeText(bytes)) return OCTET_STREAM;
  const named = TEXT_SUBTYPES[extensionOf(fileName)] ?? (hint && TEXT_MIMES.has(hint) ? hint : undefined);
  if (named === "application/json") {
    try {
      JSON.parse(Buffer.from(bytes).toString("utf8"));
      return named;
    } catch {
      return "text/plain";
    }
  }
  return named ?? "text/plain";
}

export const MAX_FILE_NAME_CHARS = 255;

/**
 * A name fit to store and to send back in `Content-Disposition`: no path (only what follows the last
 * slash or backslash), no control characters, no leading dots, at most 255 characters, never empty.
 */
export function safeFileName(raw: unknown, fallback = "file"): string {
  const s = typeof raw === "string" ? raw : "";
  const base = s.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, "").replace(/^\.+/, "").trim();
  const cut = clean.length > MAX_FILE_NAME_CHARS ? clean.slice(0, MAX_FILE_NAME_CHARS) : clean;
  return cut || fallback;
}

export function sha256OfBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * The most of a file the reader parses as a PDF or an office document: twice the shared extractor's
 * default (`EXTRACT_MAX_INPUT_BYTES`). A file over it is said to be too large to read, never cut.
 * Written as a number rather than imported: that constant lives in `@codefox/shared/files/extract`,
 * which loads unpdf and mammoth at import, and those parsers stay out of this process (they run in
 * the reader's child). `file-content.test.ts` holds the two together.
 */
export const READ_PARSE_MAX_BYTES = 20 * 1024 * 1024;
/** A PDF's pages, at most, that a page window reads; a longer one is read whole with offset/max_chars. */
export const READ_MAX_PAGES = 500;
/** What one `foxden_read_file` answer carries by default, and the most it will. */
export const READ_DEFAULT_CHARS = 20_000;
export const READ_MAX_CHARS = 100_000;
/** The most pages one page window returns. */
export const READ_PAGES_PER_CALL = 50;
/** The most of a document's text the reader keeps (a PDF's pages together, too); past it the text stops, and says so. */
export const READ_TEXT_MAX_CHARS = 5_000_000;

/**
 * A PDF or office document is parsed in a child process (`@codefox/shared/files/read-document`,
 * as Fennec and Library read theirs), never in the process serving the console and every sign-in: a zip
 * that expands to hundreds of millions of characters, or a PDF that takes a minute of CPU, ends that child
 * and is answered as unreadable. Its heap ceiling, and its deadline, which a person is waiting on.
 */
export const READ_MEMORY_MB = 512;
export const READ_TIMEOUT_MS = 20_000;

/**
 * Where the reader's worker is: in the shared package's source, two levels above this app at
 * `packages/shared`, the tsconfig path's `../../packages/shared/src`. That holds in a checkout (through the
 * `products/admin/packages/shared` symlink) and in the image (`/repo/packages/shared`, the Dockerfile),
 * because the working directory is this app's in both: `npm run dev` and the tests run here, and Next's
 * standalone `server.js` changes to its own directory, `/repo/apps/auth`. Named because a Next bundle's
 * own `import.meta.url` does not point at the package (Fennec's `READ_WORKER`).
 */
export const READ_WORKER = path.join(process.cwd(), "..", "..", "packages", "shared", "src", "files", "read-document.worker.ts");

/** The reader; replaceable in a test that must not start a process. */
export const reader = { read: readDocument };

/**
 * How many reads may wait behind the one parsing. Each waiting read holds its file's bytes (up to
 * `READ_PARSE_MAX_BYTES`), so the line is short and the next one is told to come back, never queued.
 */
export const READ_QUEUE_MAX = 4;

let readers: Promise<unknown> = Promise.resolve();
/** The parse running plus the reads waiting behind it. */
let inLine = 0;

/** Whether a parse asked for now would be refused as busy (`withReader`), so a caller need not fetch bytes first. */
export const readerBusy = (): boolean => inLine > READ_QUEUE_MAX;

/**
 * One reader process at a time: each may take `READ_MEMORY_MB` of heap, and the box is shared. At most
 * `READ_QUEUE_MAX` wait; past that, null, and the caller answers busy. A reader that overruns
 * `READ_TIMEOUT_MS` is killed, so the line moves on.
 */
function withReader<T>(work: () => Promise<T>): Promise<T> | null {
  if (readerBusy()) return null;
  inLine++;
  const run = readers.then(work, work).finally(() => {
    inLine--;
  });
  readers = run.catch(() => undefined);
  return run;
}

export type ReadFailure = {
  ok: false;
  code: "binary" | "too_large" | "unreadable" | "bad_pages" | "password" | "busy";
  message: string;
};

export type ReadText =
  | { ok: true; kind: string; text: string; totalChars: number; offset: number; nextOffset: number | null; truncated: boolean; cut: boolean }
  | { ok: true; kind: "pdf"; pages: Array<{ page: number; text: string }>; totalPages: number; from: number; to: number }
  | ReadFailure;

/** What a read turned away by `withReader` answers. */
export const READER_BUSY: ReadFailure = {
  ok: false,
  code: "busy",
  message: "Codefox is reading other documents right now, so this one was not read. Try again shortly.",
};

/** `pages` as a model writes it: `"3"`, `"2-5"`; null when it is neither. */
export function parsePages(raw: string): { from: number; to: number } | null {
  const m = /^\s*(\d{1,5})\s*(?:-\s*(\d{1,5})\s*)?$/.exec(raw);
  if (!m) return null;
  const from = Number(m[1]);
  const to = m[2] === undefined ? from : Number(m[2]);
  if (from < 1 || to < from) return null;
  return { from, to };
}

function windowed(kind: string, full: string, offset: number, maxChars: number, cut = false): ReadText {
  const start = Math.min(offset, full.length);
  const end = Math.min(full.length, start + maxChars);
  return {
    ok: true,
    kind,
    text: full.slice(start, end),
    totalChars: full.length,
    offset: start,
    nextOffset: end < full.length ? end : null,
    truncated: end < full.length,
    cut,
  };
}

/**
 * Why a file of this type and size cannot be read as text (with these options), from what the store knows
 * of it without its bytes; null when it can. `readFileText` asks first, and so does `foxden_read_file`,
 * so a file that will be refused is never fetched.
 */
export function unreadable(mime: string, size: number, opts: { pages?: string }): ReadFailure | null {
  if (isTextMime(mime)) return null;
  const parsed = mime === "application/pdf" || mime.startsWith("application/vnd.openxmlformats-officedocument.");
  if (!parsed) {
    return {
      ok: false,
      code: "binary",
      message: `This file is ${mime}, which has no text to read here. Get it with foxden_download_file, or hand it to a tool as its foxden-file: handle.`,
    };
  }
  if (size > READ_PARSE_MAX_BYTES) {
    return {
      ok: false,
      code: "too_large",
      message: `This file is over the ${READ_PARSE_MAX_BYTES / (1024 * 1024)} MB that can be read as text here. Get it with foxden_download_file instead.`,
    };
  }
  if (opts.pages !== undefined) {
    if (mime !== "application/pdf") return { ok: false, code: "bad_pages", message: "pages applies only to a PDF; use offset and max_chars for this file." };
    if (!parsePages(opts.pages)) return { ok: false, code: "bad_pages", message: 'pages must be one page ("3") or a range ("2-5").' };
  }
  return null;
}

/** A parsed document as the cache keeps it: its whole text, or a PDF's pages. */
type Parsed = { kind: string; text: string; cut: boolean } | { kind: "pdf"; pages: Array<{ page: number; text: string }> };

/** How many parsed documents are kept, and how many characters they may hold together. */
export const READ_CACHE_ENTRIES = 4;
export const READ_CACHE_MAX_CHARS = 10_000_000;

const charsOf = (p: Parsed): number => ("pages" in p ? p.pages.reduce((n, pg) => n + pg.text.length, 0) : p.text.length);

/**
 * `foxden_read_file` is built for paging ("call again with offset N"), so each window must not read the
 * whole file and parse the whole document again: the last few documents parsed are kept, least recently
 * used first out. Never a way round the ownership check: the caller asks the store for the file's
 * metadata (scoped to its owner) on every call, and only then uses the key, which names the file's id
 * and its content (`documentKey`), so a file replaced or deleted is never answered from here.
 */
const cache = new Map<string, Parsed>();

/** The cache key for one stored file's content: its id, hash, size and creation, so new bytes are never an old key. */
export function documentKey(file: { id: string; sha256: string | null; size: number; createdAt: string }): string {
  return `${file.id}|${file.sha256 ?? "-"}|${file.size}|${file.createdAt}`;
}

const keyFor = (key: string, pages: boolean) => `${key}|${pages ? "pages" : "text"}`;

function remember(key: string, parsed: Parsed): void {
  const chars = charsOf(parsed);
  if (chars > READ_CACHE_MAX_CHARS) return;
  cache.delete(key);
  cache.set(key, parsed);
  let total = 0;
  for (const p of cache.values()) total += charsOf(p);
  for (const [k, p] of cache) {
    if (cache.size <= READ_CACHE_ENTRIES && total <= READ_CACHE_MAX_CHARS) break;
    cache.delete(k);
    total -= charsOf(p);
  }
}

function recall(key: string): Parsed | undefined {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
  }
  return hit;
}

/** Forget every parsed document (tests). */
export function clearReadCache(): void {
  cache.clear();
}

function answer(parsed: Parsed, opts: { pages?: string; offset?: number; maxChars?: number }): ReadText {
  if ("pages" in parsed) {
    const range = parsePages(opts.pages ?? "1")!;
    const total = parsed.pages.length;
    if (range.from > total) return { ok: false, code: "bad_pages", message: `This PDF has ${total} pages.` };
    const to = Math.min(range.to, total, range.from + READ_PAGES_PER_CALL - 1);
    return { ok: true, kind: "pdf", pages: parsed.pages.slice(range.from - 1, to), totalPages: total, from: range.from, to };
  }
  const offset = Math.max(0, Math.trunc(opts.offset ?? 0));
  const maxChars = Math.min(Math.max(1, Math.trunc(opts.maxChars ?? READ_DEFAULT_CHARS)), READ_MAX_CHARS);
  return windowed(parsed.kind, parsed.text, offset, maxChars, parsed.cut);
}

/**
 * The window asked for, from a document parsed earlier (`documentKey`), or null when it is not kept (or
 * the file is text, which is never parsed). Call it only once the file is known to be the caller's.
 */
export function cachedFileText(key: string, mime: string, opts: { pages?: string; offset?: number; maxChars?: number }): ReadText | null {
  if (isTextMime(mime)) return null;
  const hit = recall(keyFor(key, opts.pages !== undefined));
  return hit ? answer(hit, opts) : null;
}

const UNREADABLE: Record<string, string> = {
  memory: `Reading this document needed more than the ${READ_MEMORY_MB} MB one read may use, so its text could not be read here. Get it with foxden_download_file instead.`,
  timeout: `This document took longer than ${READ_TIMEOUT_MS / 1000} seconds to read, so its text could not be read here. Get it with foxden_download_file instead.`,
};

const unreadableFailure = (reason: string): ReadFailure => ({
  ok: false,
  code: "unreadable",
  message: UNREADABLE[reason] ?? "This file's text could not be read.",
});

/** One document parsed in the reader process: its whole text, or with `pages` a PDF's pages. */
async function parse(bytes: Uint8Array, pages: boolean): Promise<Parsed | ReadFailure> {
  const limits = {
    maxInputBytes: READ_PARSE_MAX_BYTES,
    maxChars: READ_TEXT_MAX_CHARS,
    maxMemoryMb: READ_MEMORY_MB,
    timeoutMs: READ_TIMEOUT_MS,
    workerPath: READ_WORKER,
    ...(pages ? { pdfPages: { maxPages: READ_MAX_PAGES } } : {}),
  };
  const job = withReader(() => reader.read({ bytes }, limits));
  if (!job) return READER_BUSY;
  const read = await job.catch((): ReaderFailure => ({ error: "unreadable", reason: "crashed" }));
  if ("error" in read) {
    if (read.error === "document_too_large") return { ok: false, code: "too_large", message: "This file expands to more text than can be read here." };
    console.warn(`[suite-mcp] could not read a document: ${read.reason}${read.detail ? ` (${read.detail})` : ""}`);
    return unreadableFailure(read.reason);
  }
  if (pages) {
    const pdf = read.pdf;
    if (!pdf) return unreadableFailure("crashed");
    if ("error" in pdf) {
      if (pdf.error === "password") return { ok: false, code: "password", message: "This PDF is password-protected, so its text cannot be read." };
      if (pdf.error === "page_limit") {
        return { ok: false, code: "bad_pages", message: `This PDF has more than ${READ_MAX_PAGES} pages; read it with offset and max_chars instead of pages.` };
      }
      if (pdf.error === "text_limit") {
        return { ok: false, code: "too_large", message: "This PDF has more text than pages can carry here; read it with offset and max_chars instead." };
      }
      return { ok: false, code: "unreadable", message: "This PDF's text could not be read." };
    }
    return { kind: "pdf", pages: pdf.pages.map((p) => ({ page: p.page, text: p.text })) };
  }
  if (!read.file) return unreadableFailure("crashed");
  return { kind: read.file.kind, text: read.file.text, cut: read.file.truncated };
}

/**
 * A file's text: a PDF, DOCX, PPTX or XLSX through the shared reader in a child process (with any value
 * that looks like a credential replaced by a marker, as everywhere the suite reads a document), text
 * formats as they are, in this process. `pages` reads a PDF a page window at a time; otherwise the whole
 * text is windowed by `offset` and `maxChars`, and the answer says the total so the agent can page.
 * With `key` (`documentKey`), what was parsed is kept for the next window (`cachedFileText`).
 */
export async function readFileText(
  bytes: Uint8Array,
  mime: string,
  opts: { pages?: string; offset?: number; maxChars?: number },
  key?: string,
): Promise<ReadText> {
  const refused = unreadable(mime, bytes.byteLength, opts);
  if (refused) return refused;
  if (isTextMime(mime)) return answer({ kind: "text", text: Buffer.from(bytes).toString("utf8"), cut: false }, opts);
  const pages = opts.pages !== undefined;
  const parsed = await parse(bytes, pages);
  if ("ok" in parsed) return parsed;
  if (key !== undefined) remember(keyFor(key, pages), parsed);
  return answer(parsed, opts);
}
