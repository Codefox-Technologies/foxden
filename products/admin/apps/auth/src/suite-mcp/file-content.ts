import { fileTypeFromBuffer } from "file-type";
import { readDocument, type ReadFailure as ReaderFailure } from "@codefox/shared/files/read-document.ts";

/**
 * **The type comes from the bytes**, never from a name or a client's content type. Bytes nothing recognises
 * are text only when they decode as UTF-8 with no NUL; only then is a text subtype the name or caller gives
 * believed, because those formats have no magic number and every download is an attachment with `nosniff`.
 * Anything else is `application/octet-stream`.
 */

const OCTET_STREAM = "application/octet-stream";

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

export function isTextMime(mime: string): boolean {
  return TEXT_MIMES.has(mime) || mime.startsWith("text/") || mime === "application/xml" || mime === "image/svg+xml";
}

/** Valid UTF-8 with no NUL. */
function looksLikeText(bytes: Uint8Array): boolean {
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

const MAX_FILE_NAME_CHARS = 255;

/**
 * Fit for `Content-Disposition`: no path, no control characters, no leading dots, at most 255 characters,
 * never empty.
 */
export function safeFileName(raw: unknown, fallback = "file"): string {
  const s = typeof raw === "string" ? raw : "";
  const base = s.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, "").replace(/^\.+/, "").trim();
  const cut = clean.length > MAX_FILE_NAME_CHARS ? clean.slice(0, MAX_FILE_NAME_CHARS) : clean;
  return cut || fallback;
}

/** A file over it is said to be too large to read, never cut. */
const READ_PARSE_MAX_BYTES = 20 * 1024 * 1024;
/** A longer PDF is read whole. */
const READ_MAX_PAGES = 500;
const READ_PAGES_PER_CALL = 50;
/** Past it the text stops, and says so. */
const READ_TEXT_MAX_CHARS = 5_000_000;

/**
 * A document is parsed in a child process, never in the one serving every sign-in: a zip that expands without
 * end or a PDF that eats a minute of CPU ends only that child.
 */
export const READ_MEMORY_MB = 512;
const READ_TIMEOUT_MS = 20_000;

/** Each waiting read holds its file's bytes, so the line is short and the next one is told to come back. */
const READ_QUEUE_MAX = 4;

let readers: Promise<unknown> = Promise.resolve();
let inLine = 0;

/** So a caller need not fetch bytes first. */
export const readerBusy = (): boolean => inLine > READ_QUEUE_MAX;

/**
 * One reader process at a time: each may take `READ_MEMORY_MB`, and the box is shared. Null when the line is
 * full. A reader that overruns `READ_TIMEOUT_MS` is killed.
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
  /** `note` says what of the document is not in the text. */
  | { ok: true; text: string; note?: string }
  | ReadFailure;

export const READER_BUSY: ReadFailure = {
  ok: false,
  code: "busy",
  message: "Codefox is reading other documents right now, so this one was not read. Try again shortly.",
};

/** `"3"` or `"2-5"`; null when it is neither. */
function parsePages(raw: string): { from: number; to: number } | null {
  const m = /^\s*(\d{1,5})\s*(?:-\s*(\d{1,5})\s*)?$/.exec(raw);
  if (!m) return null;
  const from = Number(m[1]);
  const to = m[2] === undefined ? from : Number(m[2]);
  if (from < 1 || to < from) return null;
  return { from, to };
}

/** Asked before the bytes are fetched, from the type and size alone. Null when it can be read. */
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
    if (mime !== "application/pdf") return { ok: false, code: "bad_pages", message: "pages applies only to a PDF; read this file without it." };
    if (!parsePages(opts.pages)) return { ok: false, code: "bad_pages", message: 'pages must be one page ("3") or a range ("2-5").' };
  }
  return null;
}

type Parsed = { text: string; cut: boolean } | { pages: Array<{ page: number; text: string }> };

const READ_CACHE_ENTRIES = 4;
const READ_CACHE_MAX_CHARS = 10_000_000;

const charsOf = (p: Parsed): number => ("pages" in p ? p.pages.reduce((n, pg) => n + pg.text.length, 0) : p.text.length);

/**
 * Never a way round the ownership check: the caller asks the store for the file's metadata (scoped to its
 * owner) on every call, and only then uses the key, which names the file's id and content, so a replaced or
 * deleted file is never answered from here.
 */
const cache = new Map<string, Parsed>();

/** Its id, hash, size and creation, so new bytes are never an old key. */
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

function answer(parsed: Parsed, opts: { pages?: string }): ReadText {
  if ("pages" in parsed) {
    const range = parsePages(opts.pages ?? "1")!;
    const total = parsed.pages.length;
    if (range.from > total) return { ok: false, code: "bad_pages", message: `This PDF has ${total} pages.` };
    const to = Math.min(range.to, total, range.from + READ_PAGES_PER_CALL - 1);
    const text = parsed.pages.slice(range.from - 1, to).map((p) => `--- page ${p.page} of ${total} ---\n${p.text}`).join("\n\n");
    return { ok: true, text, ...(to < Math.min(range.to, total) ? { note: `${READ_PAGES_PER_CALL} pages are read at once: ask for the rest from page ${to + 1}.` } : {}) };
  }
  return { ok: true, text: parsed.text, ...(parsed.cut ? { note: `The document goes on: only its first ${READ_TEXT_MAX_CHARS / 1_000_000} million characters are read.` } : {}) };
}

/** Null when it is not kept. Call it only once the file is known to be the caller's. */
export function cachedFileText(key: string, mime: string, opts: { pages?: string }): ReadText | null {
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

async function parse(bytes: Uint8Array, pages: boolean): Promise<Parsed | ReadFailure> {
  const limits = {
    maxInputBytes: READ_PARSE_MAX_BYTES,
    maxChars: READ_TEXT_MAX_CHARS,
    maxMemoryMb: READ_MEMORY_MB,
    timeoutMs: READ_TIMEOUT_MS,
    ...(pages ? { pdfPages: { maxPages: READ_MAX_PAGES } } : {}),
  };
  const job = withReader(() => readDocument({ bytes }, limits));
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
        return { ok: false, code: "bad_pages", message: `This PDF has more than ${READ_MAX_PAGES} pages; read it without pages.` };
      }
      if (pdf.error === "text_limit") {
        return { ok: false, code: "too_large", message: "This PDF has more text than pages can carry here; read it without pages." };
      }
      return { ok: false, code: "unreadable", message: "This PDF's text could not be read." };
    }
    return { pages: pdf.pages.map((p) => ({ page: p.page, text: p.text })) };
  }
  if (!read.file) return unreadableFailure("crashed");
  return { text: read.file.text, cut: read.file.truncated };
}

/**
 * A document goes through the shared reader in a child process, with any value that looks like a credential
 * replaced by a marker. What was parsed is kept under `key` (`documentKey`).
 */
export async function readFileText(
  bytes: Uint8Array,
  mime: string,
  opts: { pages?: string },
  key: string,
): Promise<ReadText> {
  const refused = unreadable(mime, bytes.byteLength, opts);
  if (refused) return refused;
  if (isTextMime(mime)) return answer({ text: Buffer.from(bytes).toString("utf8"), cut: false }, opts);
  const pages = opts.pages !== undefined;
  const parsed = await parse(bytes, pages);
  if ("ok" in parsed) return parsed;
  remember(keyFor(key, pages), parsed);
  return answer(parsed, opts);
}
