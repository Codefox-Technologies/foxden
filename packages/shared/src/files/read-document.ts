import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import type { CredentialHit } from "./credentials.ts";

/**
 * Reads a document's text in a process of its own (the binary of `packages/doc-reader-rs`), because a document is
 * a stranger's bytes: a 491 KB DOCX can expand to 203 million characters. It runs under a memory ceiling, a CPU
 * ceiling and a deadline, and gets one JSON job on stdin and no environment: no database URL, session secret or
 * store key.
 * The type is sniffed from the bytes, never taken from a name or a client's content type. A scanned PDF yields no
 * text: nothing here does OCR.
 * A failed read answers why and never throws: `document_too_large`, or `unreadable` with `memory`, `timeout`,
 * `parse` or `crashed`.
 */

export const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export type PdfPagesError = "password" | "page_limit" | "text_limit" | "invalid_pdf";

export interface ReadPart {
  kind: "text" | "pdf" | "docx" | "pptx" | "xlsx";
  /** The type sniffed from the bytes; null for text given inline or bytes nothing recognised. */
  mime: string | null;
  /** The text, capped and with each credential value replaced by a marker; empty when not kept. */
  text: string;
  /** True when the text was longer than `maxChars` and was cut there. */
  truncated: boolean;
  hits: CredentialHit[];
}

/** A page's text with each credential value replaced by a marker. */
export interface ReadPage {
  page: number;
  text: string;
  hits: CredentialHit[];
}

/**
 * The file's part when bytes were sent, the text's when text was; with `pdfPages`, the pages (or why not) in place
 * of the file's part.
 */
export interface ReadResult {
  file?: ReadPart;
  given?: ReadPart;
  pdf?: { pages: ReadPage[] } | { error: PdfPagesError };
}

export type ReadFailure =
  | { error: "document_too_large" }
  | { error: "unreadable"; reason: "memory" | "timeout" | "crashed" | "parse"; detail?: string };

export interface ReadOptions {
  maxInputBytes: number;
  maxChars: number;
  /** Keep the file's text (default) or only scan it, when the caller's own text is the version's. */
  keepFileText?: boolean;
  /** The reader's whole address space (`RLIMIT_AS`, which macOS does not enforce). Default 512 MB. */
  maxMemoryMb?: number;
  /** How long the read may take before the reader is killed and the read is `timeout`. Default 60 s; also its CPU ceiling. */
  timeoutMs?: number;
  /** Read the bytes as a PDF's pages (at most `maxPages`, `maxChars` in all), answered as `pdf`. */
  pdfPages?: { maxPages: number };
  /** Where the binary is. Absent: `documentReaderBinary()`. */
  binary?: string;
}

const DEFAULT_MEMORY_MB = 512;
const DEFAULT_TIMEOUT_MS = 60_000;
/** Where every image that reads documents carries the binary. */
const DEFAULT_BINARY = "/usr/local/bin/foxden-doc-reader";

/**
 * `CODEFOX_DOC_READER_BIN`, else the images' path. In development and tests, also the one `scripts/bootstrap.sh`
 * builds.
 */
export function documentReaderBinary(env: Record<string, string | undefined> = process.env): string {
  if (env.CODEFOX_DOC_READER_BIN) return env.CODEFOX_DOC_READER_BIN;
  if (process.env.NODE_ENV !== "production" && !existsSync(DEFAULT_BINARY)) {
    const built = ["packages", "../../packages", ".."]
      .map((packages) => `${process.cwd()}/${packages}/doc-reader-rs/target/release/foxden-doc-reader`)
      .find((path) => existsSync(/* turbopackIgnore: true */ path));
    if (built) return built;
  }
  return DEFAULT_BINARY;
}

const crashed = (detail: string): ReadFailure => ({ error: "unreadable", reason: "crashed", detail });

export async function readDocument(input: { bytes?: Uint8Array; text?: string }, opts: ReadOptions): Promise<ReadResult | ReadFailure> {
  const { bytes, text } = input;
  if (bytes && bytes.byteLength > opts.maxInputBytes) return { error: "document_too_large" };
  let mime: string | null = null;
  if (bytes && !opts.pdfPages) {
    const { fileTypeFromBuffer } = await import("file-type");
    // Bytes the sniffer itself trips over are bytes nothing recognised.
    mime = (await fileTypeFromBuffer(bytes).catch(() => undefined))?.mime ?? null;
  }
  const payload = JSON.stringify({
    ...(typeof text === "string" ? { text } : {}),
    maxInputBytes: opts.maxInputBytes,
    maxChars: opts.maxChars,
    keepFileText: opts.keepFileText ?? true,
    ...(opts.pdfPages ? { pdfPages: { maxPages: opts.pdfPages.maxPages } } : {}),
    mime,
    ...(bytes ? { bytes: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64") } : {}),
  });
  const binary = opts.binary ?? documentReaderBinary();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  // Room for both texts, each character escaped at its longest (`\u0000`), and the hits.
  const maxAnswer = opts.maxChars * 2 * 6 + 1024 * 1024;
  return new Promise((resolve) => {
    let reader: ChildProcess;
    try {
      // The path is a variable: without this comment Next copies the whole project into the build.
      reader = spawn(/* turbopackIgnore: true */ binary, ["--max-memory-mb", String(opts.maxMemoryMb ?? DEFAULT_MEMORY_MB), "--max-cpu-seconds", String(Math.ceil(timeoutMs / 1000))], {
        // A cast: some consumers' types (Next's) make NODE_ENV a required key.
        env: {} as NodeJS.ProcessEnv,
        stdio: ["pipe", "pipe", "ignore"],
      });
    } catch {
      resolve(crashed(`the document reader could not be started: ${binary}`));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    // Why the reader was stopped here, if it was; the first reason stands.
    let stopped: ReadFailure | null = null;
    const stop = (why: ReadFailure) => {
      stopped ??= why;
      reader.kill("SIGKILL");
    };
    const timer = setTimeout(() => stop({ error: "unreadable", reason: "timeout" }), timeoutMs);
    reader.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxAnswer) stop(crashed("the document reader answered more than a read can hold"));
      else chunks.push(chunk);
    });
    // Spawn errors (ENOENT, EACCES) come here; nothing ran.
    reader.once("error", () => stop(crashed(`the document reader could not be started: ${binary}`)));
    // A reader that died before reading its job closes stdin under us; its exit says how it ended.
    reader.stdin?.once("error", () => {});
    // `close` follows exit and the last of stdout, so a killed reader is reaped before the caller goes on.
    reader.once("close", (code, signal) => {
      clearTimeout(timer);
      if (stopped) return resolve(stopped);
      // Killed by a signal (SIGABRT on a failed allocation, SIGXCPU, SIGSEGV): the file broke it under its ceilings.
      if (signal) return resolve({ error: "unreadable", reason: "memory" });
      if (code !== 0) return resolve(crashed(`the document reader exited with ${code}`));
      let answer: unknown;
      try {
        answer = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        answer = null;
      }
      if (answer === null || typeof answer !== "object" || Array.isArray(answer)) return resolve(crashed("the document reader did not answer with an object"));
      resolve(answer as ReadResult | ReadFailure);
    });
    reader.stdin?.end(payload);
  });
}
