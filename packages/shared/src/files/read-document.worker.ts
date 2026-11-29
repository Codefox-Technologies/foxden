import { redactCredentials } from "./credentials.ts";
import { extractFileText, extractPdfPages } from "./extract.ts";
import type { ReadFailure, ReadJob, ReadPart, ReadResult } from "./read-document.ts";

/**
 * The worker half of `readDocument`: everything a hostile file
 * can make expensive happens here, under a separate process's heap ceiling
 * and the caller's deadline. Plain Node
 * runs it from source (type stripping), so it imports `.ts` files only and
 * uses no syntax that needs a compiler.
 */

/** Postgres text cannot hold NUL, and a PDF's text layer sometimes carries one. */
const withoutNul = (text: string) => text.replace(/\u0000/g, "");

function part(text: string, maxChars: number, keepText: boolean, mime: string | null, kind: ReadPart["kind"]): ReadPart {
  const truncated = text.length > maxChars;
  const kept = withoutNul(truncated ? text.slice(0, maxChars) : text);
  const { text: redacted, hits } = redactCredentials(kept);
  return { kind, mime, text: keepText ? redacted : "", truncated, hits };
}

async function run(job: ReadJob): Promise<ReadResult | ReadFailure> {
  const result: ReadResult = {};
  if (job.bytes && job.pdfPages) {
    const read = await extractPdfPages(job.bytes, { maxPages: job.pdfPages.maxPages, maxChars: job.maxChars });
    result.pdf =
      "error" in read
        ? { error: read.error }
        : { pages: read.pages.map((p) => ({ page: p.page, ...redactCredentials(withoutNul(p.text)) })) };
  } else if (job.bytes) {
    // The cap is applied by the extractor, so a long text is never held twice.
    const read = await extractFileText(job.bytes, { maxInputBytes: job.maxInputBytes, maxChars: job.maxChars + 1 });
    if ("error" in read) return read;
    result.file = part(read.text, job.maxChars, job.keepFileText, read.mime, read.kind);
  }
  if (typeof job.text === "string") result.given = part(job.text, job.maxChars, true, null, "text");
  return result;
}

process.once("disconnect", () => process.exit(0));
process.once("message", (job: ReadJob) => {
  const reply = (result: ReadResult | ReadFailure) => {
    if (process.connected) process.send?.(result, () => {
      if (process.connected) process.disconnect?.();
    });
  };
  void run(job).then(
    reply,
    (err: unknown) => reply({ error: "unreadable", reason: "parse", detail: String((err as Error)?.message ?? err).slice(0, 200) }),
  );
});
