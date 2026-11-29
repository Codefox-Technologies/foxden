/**
 * Text extraction and credential scanning for one file version (design §5.4, §15.1, §16.4), run by
 * the extractor (`lib/files/worker.ts`) from the job `insertVersion` enqueued, never inline in an
 * upload. It follows Fennec's `content.ts`: the bytes are read by the shared reader in a child process
 * with a heap ceiling, a deadline and a cap on the text (`readDocument`), which also scans the text and
 * puts a marker where each credential value was, so the stored text never holds one.
 *
 * An artifact's version (§10) is read here too (`readArtifact`): its visible text for search, its source
 * and text assets for credentials.
 *
 * What it writes is `file_texts` (0005), the table search indexes:
 * - `scanned`, with the text (redacted), for a PDF with a text layer, a Word, PowerPoint or Excel file
 *   (DOCX, PPTX, XLSX; the last two, `@codefox/shared/files/office.ts`), or UTF-8 text;
 * - `not-scanned`, with why: `too-large` (over the shared extractor's 10 MB), `no-text-layer` (a
 *   scanned PDF: there is no OCR yet), `unsupported-type` (an image, a video, an archive...) or
 *   `failed` (the reader ran out of memory or time, or could not parse it).
 *
 * XML is text: an SVG with an XML prolog, which the sniffer calls `application/xml`, is read and
 * scanned as text, as one without a prolog (`text/plain`) always was.
 *
 * **An unreadable file is never treated as clean.** A file version is flagged from the moment it is
 * made (`insertVersion`); a clean scan clears the flag, a scan that finds a credential keeps it and
 * tells the version's authors and the space's managers (an outbox event), and a file that was not
 * scanned stays flagged until an admin releases it (lib/files/release.ts, which says which of the two
 * holds a version back). A picture or a film is the exception (`heldWhenNotScanned`, owner):
 * it has no text to hold a credential, so not scanning it holds nothing, whatever its size.
 *
 * A version is read once, with one exception: one this extractor once called `unsupported-type` whose
 * type it now reads (a deck or a workbook earlier, queued again by 0050) is read again.
 */
import path from "node:path";
import { findCredentials, redactCredentials } from "@codefox/shared/files/credentials.ts";
import { PPTX_MIME, XLSX_MIME } from "@codefox/shared/files/office.ts";
import { readDocument } from "@codefox/shared/files/read-document.ts";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { artifactAssets, blobs, fileTexts, pages, renders, versions, type NotScannedReason } from "@/lib/db/schema";
import { keptType, scansAsText, scanText, visibleText } from "@/lib/artifacts/parse";
import { readBytes, readText } from "@/lib/artifacts/read";
import { withPageLock } from "@/lib/doc/log";
import { emit } from "@/lib/write/events";
import { indexFileText } from "@/lib/write/seams";
import { DOCX_MIME } from "./blobs";
import { heldWhenNotScanned } from "./types";
import type { BlobStore } from "./store";

/** The shared extractor's limit (`EXTRACT_MAX_INPUT_BYTES` in packages/shared/src/files/extract.ts): it reads no more. */
export const EXTRACT_MAX_BYTES = 10 * 1024 * 1024;
/** The most text one version keeps (Fennec's `MAX_STORED_CHARS`): past it the text is cut, the file kept whole. */
export const MAX_STORED_CHARS = 10_000_000;
/** One reader's heap ceiling and deadline. */
export const READ_MEMORY_MB = 512;
export const READ_TIMEOUT_MS = 60_000;

/**
 * Where the reader's worker is: beside the shared package's source, which the image carries at
 * `packages/shared` under the working directory as a checkout does through the symlink (Fennec's
 * `READ_WORKER`, for the same reason: a bundle's `import.meta.url` does not point at the package).
 */
const READ_WORKER = path.join(process.cwd(), "packages", "shared", "src", "files", "read-document.worker.ts");

/** The reader; replaceable in a test that must not start a process. */
export const reader = { read: readDocument };

export type Extraction = { status: "scanned"; text: string; hits: Array<{ kind: string; line: number }> } | { status: "not-scanned"; reason: NotScannedReason };

/** XML (an SVG with its prolog among it), which the sniffer names but which is text to read and scan. */
const XML_TYPES: ReadonlySet<string> = new Set(["application/xml", "image/svg+xml"]);

/** The types the shared extractor reads; anything else is not sent to it. */
export const readableType = (contentType: string) =>
  contentType === "application/pdf" || contentType === DOCX_MIME || contentType === PPTX_MIME || contentType === XLSX_MIME || contentType.startsWith("text/") || XML_TYPES.has(contentType);

async function readAll(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/** What one blob holds, read in the child process. */
export async function readBlob(store: BlobStore, blob: { hash: string; size: number; contentType: string }): Promise<Extraction> {
  if (blob.size > EXTRACT_MAX_BYTES) return { status: "not-scanned", reason: "too-large" };
  if (!readableType(blob.contentType)) return { status: "not-scanned", reason: "unsupported-type" };
  const bytes = await readAll(await store.read(blob.hash));
  const read = await reader.read(
    { bytes },
    { maxInputBytes: EXTRACT_MAX_BYTES, maxChars: MAX_STORED_CHARS, maxMemoryMb: READ_MEMORY_MB, timeoutMs: READ_TIMEOUT_MS, workerPath: READ_WORKER },
  );
  if ("error" in read) {
    if (read.error === "document_too_large") return { status: "not-scanned", reason: "too-large" };
    console.warn(`[extractor] could not read ${blob.hash}: ${read.reason}${read.detail ? ` (${read.detail})` : ""}`);
    return { status: "not-scanned", reason: "failed" };
  }
  const file = read.file!;
  if (file.kind === "pdf" && !file.text.trim()) return { status: "not-scanned", reason: "no-text-layer" };
  if (file.kind === "text" && file.mime && !XML_TYPES.has(file.mime)) return { status: "not-scanned", reason: "unsupported-type" };
  return { status: "scanned", text: file.text, hits: file.hits };
}

/**
 * An artifact's version (§10): what a reader sees of it, as text, for search, and its source and every
 * file its folder holds that a scan reads, scanned for credentials, as its save scanned them. A file its page
 * uses that is over the size a scan reads leaves the version not scanned; a file of another kind that large is
 * passed over, since no page is ever sent it and an agent is held from it where the folder is handed back. Read here rather than in a child process: it is HTML,
 * parsed by the standard's own parser in linear time, and bounded by the same 10 MB.
 */
export async function readArtifact(db: Db, store: BlobStore, v: { versionId: string; hash: string; size: number }): Promise<Extraction> {
  if (v.size > EXTRACT_MAX_BYTES) return { status: "not-scanned", reason: "too-large" };
  const html = await readText(store, v.hash);
  const hits = findCredentials(html);
  const assets = await db.select({ path: artifactAssets.path, hash: artifactAssets.blobHash, size: artifactAssets.size }).from(artifactAssets).where(eq(artifactAssets.versionId, v.versionId));
  for (const a of assets) {
    const t = keptType(a.path);
    if (!scansAsText(t.category, t.contentType)) continue;
    if (a.size > EXTRACT_MAX_BYTES) {
      if (t.category === "other") continue;
      return { status: "not-scanned", reason: "too-large" };
    }
    hits.push(...findCredentials(scanText(await readBytes(store, a.hash))));
  }
  const text = redactCredentials(visibleText(html)).text.slice(0, MAX_STORED_CHARS);
  return { status: "scanned", text, hits };
}

/**
 * Whether a version stays flagged once read (see the header): it holds something shaped like a credential, it is a
 * PDF made of a flagged page (`inherited`), or it was not scanned, unless it is a picture or a film.
 */
export const heldAfterRead = (outcome: Extraction, contentType: string, inherited: boolean): boolean =>
  (outcome.status === "not-scanned" && heldWhenNotScanned(contentType)) || (outcome.status === "scanned" && outcome.hits.length > 0) || inherited;

/** The job: read the version's file once and record what it holds. A version already read, or purged since, is left alone. */
export async function extractVersion(db: Db, store: BlobStore, versionId: string): Promise<Extraction | null> {
  const [v] = await db
    .select({ pageId: versions.pageId, hash: blobs.hash, size: blobs.size, contentType: blobs.contentType, kind: pages.kind })
    .from(versions)
    .innerJoin(blobs, eq(blobs.hash, versions.blobHash))
    .innerJoin(pages, eq(pages.id, versions.pageId))
    .where(eq(versions.id, versionId));
  if (!v) return null;
  const [done] = await db.select({ status: fileTexts.status, reason: fileTexts.reason }).from(fileTexts).where(eq(fileTexts.versionId, versionId));
  const again = done?.reason === "unsupported-type" && v.kind === "file" && readableType(v.contentType);
  if (done && !again) return null;

  const outcome = v.kind === "artifact" ? await readArtifact(db, store, { versionId, hash: v.hash, size: v.size }) : await readBlob(store, v);
  // The page lock first, then the version's row (lib/doc/log.ts's order): a purge takes both, so it
  // lands wholly before or after this.
  return withPageLock(db, v.pageId, async (tx) => {
    const [row] = await tx
      .select({ organisationId: versions.organisationId, pageId: versions.pageId, number: versions.number, authorIds: versions.authorIds, blobHash: versions.blobHash })
      .from(versions)
      .where(eq(versions.id, versionId))
      .for("update");
    if (!row?.blobHash) return null;
    // Read again: its old finding goes in the same transaction, so a crash leaves the old one standing.
    if (again) await tx.delete(fileTexts).where(and(eq(fileTexts.versionId, versionId), eq(fileTexts.reason, "unsupported-type")));
    const inserted = await tx
      .insert(fileTexts)
      .values({
        organisationId: row.organisationId,
        versionId,
        status: outcome.status,
        reason: outcome.status === "not-scanned" ? outcome.reason : null,
        text: outcome.status === "scanned" ? outcome.text : null,
      })
      .onConflictDoNothing()
      .returning({ versionId: fileTexts.versionId });
    if (!inserted.length) return null;
    const hits = outcome.status === "scanned" ? outcome.hits : [];
    // A PDF the renderer made of a flagged version keeps the flag whatever its own text shows: a value
    // drawn as an image, or in a script, is in the PDF without being in its text (lib/render/jobs.ts).
    const [inherited] = await tx.select({ id: renders.id }).from(renders).where(and(eq(renders.outputVersionId, versionId), eq(renders.sourceFlagged, true))).limit(1);
    await tx
      .update(versions)
      .set({ credentialFlagged: heldAfterRead(outcome, v.contentType, !!inherited) })
      .where(and(eq(versions.id, versionId), sql`${versions.purgedAt} IS NULL`));
    const at = { organisationId: row.organisationId, pageId: row.pageId, versionId, version: row.number };
    // What kind of value, on which line: never the value.
    if (hits.length) await emit(tx, "library.credential.flagged", { ...at, authorIds: row.authorIds, hits, in: v.kind === "artifact" ? "artifact" : "file" });
    await indexFileText(tx, { ...at, status: outcome.status, text: outcome.status === "scanned" ? outcome.text : null });
    return outcome;
  });
}
