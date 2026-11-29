import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fork, type ChildProcess } from "node:child_process";
import type { CredentialHit } from "./credentials.ts";
import type { ExtractedFile, PdfPagesError } from "./extract.ts";

/**
 * Read a document's text outside the application's process
 * (Fennec's client documents; the risk review).
 *
 * A DOCX is a zip, and 491 KB of one expanded to 203 million characters and
 * took the server down; a 204 KB PDF took 8.7 s of CPU. So the bytes are read
 * in a child process with a V8 heap ceiling (`maxMemoryMb`) and a deadline
 * (`timeoutMs`), the text is capped at `maxChars`, and the credential scan
 * and redaction (`credentials.ts`) run there too, since a ten-million
 * character scan is a second of CPU. A reader that runs out of heap or time
 * returns `unreadable`: the caller keeps the file and says it has no text.
 * The reader gets none of the caller's environment (`readerEnv`): it holds
 * no database URL, session secret or store key while it parses a stranger's
 * bytes.
 * Worker-thread heap exhaustion can abort the whole process, so the reader
 * needs its own process. This is not an OS memory quota or a security sandbox;
 * native allocations and concurrent readers still need host resource limits.
 *
 * The worker is `read-document.worker.ts`, run from source by plain Node; a
 * bundled caller passes its path (`workerPath`), since a bundle's own
 * `import.meta.url` does not point at this package. Keep that path contract
 * even though the reader now runs as a process rather than a worker thread.
 *
 * `pdfPages` (Admin's `codefox_read_file`) reads a PDF's bytes a
 * page at a time instead (`extractPdfPages`), under the same ceiling and
 * deadline, each page redacted as a file's text is; the answer is `pdf`.
 */

export interface ReadPart {
  /** What the bytes were read as (`extractFileText`): a deck's and a workbook's text. */
  kind: ExtractedFile["kind"];
  /** The type sniffed from the bytes; null for text given inline or bytes nothing recognised. */
  mime: string | null;
  /** The text, capped and with each credential value replaced by a marker; empty when not kept. */
  text: string;
  /** True when the text was longer than `maxChars` and was cut there. */
  truncated: boolean;
  hits: CredentialHit[];
}

/** One page of a PDF read with `pdfPages`: its text with each credential value replaced by a marker. */
export interface ReadPage {
  page: number;
  text: string;
  hits: CredentialHit[];
}

/**
 * What came back: the file's part when bytes were sent, the given text's when text was, and with
 * `pdfPages` the PDF's pages (or why they could not be read) in place of the file's part.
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
  /** The reader process's old-generation heap ceiling, not total RSS. Default 512 MB. */
  maxMemoryMb?: number;
  /** How long reading may take before the worker is terminated. Default 60 s. */
  timeoutMs?: number;
  /** Where `read-document.worker.ts` is, for a caller whose bundle moved this file. */
  workerPath?: string;
  /** Read the bytes as a PDF's pages (at most `maxPages`, `maxChars` in all), answered as `pdf`. */
  pdfPages?: { maxPages: number };
}

/** What the worker is sent. */
export interface ReadJob {
  bytes?: Uint8Array;
  text?: string;
  maxInputBytes: number;
  maxChars: number;
  keepFileText: boolean;
  pdfPages?: { maxPages: number };
}

const DEFAULT_MEMORY_MB = 512;
const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * The reader's whole environment: its path, locale, clock and temp
 * directory, the caller's own. Nothing else, NODE_OPTIONS included (no
 * inspector or loader of the caller's, as with `execArgv`).
 */
const READER_ENV = ["PATH", "TMPDIR", "TZ", "LANG", "LC_ALL", "NODE_ENV"];

function readerEnv(): NodeJS.ProcessEnv {
  // A cast: some consumers' types (Next's) make NODE_ENV a required key, which a caller may not have.
  return Object.fromEntries(READER_ENV.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]])) as NodeJS.ProcessEnv;
}

function defaultWorkerPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "read-document.worker.ts");
}

/** Read `bytes` and/or `text` in a separate process; see the module comment. */
export function readDocument(input: { bytes?: Uint8Array; text?: string }, opts: ReadOptions): Promise<ReadResult | ReadFailure> {
  if (input.bytes && input.bytes.byteLength > opts.maxInputBytes) return Promise.resolve({ error: "document_too_large" });
  const job: ReadJob = {
    ...(input.bytes ? { bytes: input.bytes } : {}),
    ...(typeof input.text === "string" ? { text: input.text } : {}),
    maxInputBytes: opts.maxInputBytes,
    maxChars: opts.maxChars,
    keepFileText: opts.keepFileText ?? true,
    ...(opts.pdfPages ? { pdfPages: { maxPages: opts.pdfPages.maxPages } } : {}),
  };
  return new Promise((resolve) => {
    let worker: ChildProcess;
    try {
      worker = fork(opts.workerPath ?? defaultWorkerPath(), [], {
        // Do not inherit the caller's inspector, test loader or heap flags.
        execArgv: [`--max-old-space-size=${opts.maxMemoryMb ?? DEFAULT_MEMORY_MB}`],
        env: readerEnv(),
        serialization: "advanced",
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      });
    } catch {
      resolve({ error: "unreadable", reason: "crashed" });
      return;
    }
    let answer: ReadResult | ReadFailure | undefined;
    let outOfMemory = false;
    let stderrTail = "";
    const settle = (result: ReadResult | ReadFailure) => {
      if (answer !== undefined) return;
      answer = result;
      clearTimeout(timer);
      worker.kill("SIGKILL");
    };
    const timer = setTimeout(() => settle({ error: "unreadable", reason: "timeout" }), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    // Drain diagnostics without forwarding document contents or retaining a
    // whole crash log. Match across chunks, including the V8 fatal OOM line.
    worker.stderr?.setEncoding("utf8");
    worker.stderr?.on("data", (chunk: string) => {
      const diagnostic = stderrTail + chunk;
      outOfMemory ||= /FATAL ERROR: [^\n]*(?:heap out of memory|Allocation failed)/i.test(diagnostic);
      stderrTail = diagnostic.slice(-512);
    });
    worker.once("message", (message: ReadResult | ReadFailure) => settle(message));
    worker.once("error", () => settle({ error: "unreadable", reason: "crashed" }));
    // close follows exit AND stderr drainage. Reap the reader before resolving,
    // including after a deadline, so callers do not accumulate orphan readers.
    worker.once("close", () => {
      clearTimeout(timer);
      resolve(answer ?? { error: "unreadable", reason: outOfMemory ? "memory" : "crashed" });
    });
    try {
      worker.send(job, (err) => {
        if (err) settle({ error: "unreadable", reason: "crashed" });
      });
    } catch {
      settle({ error: "unreadable", reason: "crashed" });
    }
  });
}
