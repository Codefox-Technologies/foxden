import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { files } from "@/lib/db/schema";
import { ObjectExistsError, deleteObject, getObject, putObject } from "@/lib/storage";

/** Input pixel cap (spec §10's explicit pixel limit) — sharp refuses to decode past it. */
const PIXEL_LIMIT = 80_000_000;
const PROCESS_TIMEOUT_MS = 30_000;

/** Sniffed mime → output encoder. HEIC/HEIF re-encode to JPEG; anything absent is not an image job. */
const OUTPUT_MIME: Record<string, "image/jpeg" | "image/png" | "image/webp"> = {
  "image/jpeg": "image/jpeg",
  "image/png": "image/png",
  "image/webp": "image/webp",
  "image/heic": "image/jpeg",
  "image/heif": "image/jpeg",
};

/**
 * `withMetadata()` must never be called, so every metadata tag (EXIF, GPS, ICC) is dropped. Retry-safe: the new bytes
 * go to a new write-once key (`<storageKey>-p`), and the timeout throws, so the outbox owns retries.
 */
export async function processImage(fileId: string, now: Date = new Date()): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`file.process ${fileId} timed out after ${PROCESS_TIMEOUT_MS}ms`)), PROCESS_TIMEOUT_MS);
  });
  try {
    await Promise.race([run(fileId, now), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function run(fileId: string, now: Date): Promise<void> {
  const [f] = await db.select().from(files).where(eq(files.id, fileId)).limit(1);
  if (!f || f.purgedAt !== null || f.processedAt !== null) return; // gone, purged, or a retry after success
  const outMime = f.sniffedMime === null ? undefined : OUTPUT_MIME[f.sniffedMime];
  if (!outMime) return; // not an image — nothing to re-encode

  const sharp = (await import("sharp")).default; // lazy like heic.ts: only a process that runs this job pays the load
  const src = await getObject(f.storageKey);
  // A decode failure (e.g. HEVC-encoded HEIC on a build without the codec)
  // throws out of here: failJob backs off, and after maxAttempts the file
  // simply stays unprocessed and is served as an attachment. Acceptable.
  const pipeline = sharp(src, { limitInputPixels: PIXEL_LIMIT }).rotate();
  const bytes = await (
    outMime === "image/png" ? pipeline.png()
    : outMime === "image/webp" ? pipeline.webp({ quality: 82 })
    : pipeline.jpeg({ quality: 82 })
  ).toBuffer();

  const newKey = `${f.storageKey}-p`; // write-once: never overwrite a key, new bytes get a NEW name
  try {
    await putObject(newKey, bytes);
  } catch (err) {
    if (!(err instanceof ObjectExistsError)) throw err; // already written by an earlier attempt — proceed
  }
  if (await commitProcessed(fileId, newKey, bytes.length, outMime, now)) {
    // Best-effort: a crash between the commit UPDATE and this delete leaves
    // the old object orphaned — bounded (one object, once), and nothing was
    // erased, so it is not ledgered.
    await deleteObject(f.storageKey).catch(() => {});
  }
}

/**
 * A retention purge landing during the encode must win: an unconditional UPDATE would resurrect erased bytes. Only
 * when this returns true may the caller delete the old object.
 */
export async function commitProcessed(fileId: string, newKey: string, size: number, sniffedMime: string, now: Date): Promise<boolean> {
  const rows = await db
    .update(files)
    .set({ storageKey: newKey, size, sniffedMime, processedAt: now })
    .where(and(eq(files.id, fileId), isNull(files.processedAt), isNull(files.purgedAt)))
    .returning({ id: files.id });
  if (rows.length === 1) return true;
  const [after] = await db.select({ purgedAt: files.purgedAt }).from(files).where(eq(files.id, fileId)).limit(1);
  if (!after || after.purgedAt !== null) await deleteObject(newKey).catch(() => {}); // purge (or row deletion) won: fresh bytes must not outlive it
  return false;
}
