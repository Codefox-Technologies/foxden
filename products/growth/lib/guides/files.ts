import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { and, desc, eq, sql } from "drizzle-orm";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { guideFiles, type GuideFileType } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { deleteObject, getObjectStream, putObject } from "@/lib/storage";
import { GUIDE_FILE_REFUSE, GUIDE_LIMITS } from "./words";

/**
 * Read for what it is from its first bytes, never its name or the browser's word. Nothing here writes to
 * the local disk: the store decides where bytes live. The macro-enabled Office kinds are refused.
 */

export type GuideFileRow = typeof guideFiles.$inferSelect;

const OFFICE: ReadonlyArray<{ type: GuideFileType; main: string }> = [
  { type: "docx", main: "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml" },
  { type: "xlsx", main: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml" },
  { type: "pptx", main: "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml" },
];

export const FILE_MIME: Readonly<Record<GuideFileType, string>> = {
  pdf: "application/pdf",
  epub: "application/epub+zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/** Its last part, printable, at most 200 characters; "guide" when nothing is left. */
export function cleanFileName(raw: unknown): string {
  const base = (typeof raw === "string" ? raw : "").split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const name = base.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, GUIDE_LIMITS.fileName);
  return name || "guide";
}

const startsWith = (bytes: Uint8Array, text: string): boolean => bytes.length >= text.length && [...text].every((c, i) => bytes[i] === c.charCodeAt(0));

/** Inflated up to `budget` bytes; null when the zip has no such entry or cannot be read. */
function zipEntry(zip: Buffer, wanted: string, budget: number): Buffer | null {
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  for (let n = 0; n < count; n++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) return null;
    const method = zip.readUInt16LE(at + 10);
    const compressed = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const skip = nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    at += 46 + skip;
    if (name !== wanted) continue;
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) return null;
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + Math.min(compressed, budget * 4));
    try {
      if (method === 0) return data.length <= budget ? Buffer.from(data) : null;
      if (method === 8) return inflateRawSync(data, { maxOutputLength: budget });
    } catch {
      return null;
    }
    return null;
  }
  return null;
}

/** One of the kinds a guide offers, or the sentence that refuses it. */
export function sniffGuideFile(bytes: Uint8Array, name: string): { type: GuideFileType } | { error: string } {
  if (bytes.length === 0) return { error: GUIDE_FILE_REFUSE.empty };
  if (bytes.length > GUIDE_LIMITS.bytes) return { error: GUIDE_FILE_REFUSE.tooLarge };
  if (startsWith(bytes, "%PDF-")) return { type: "pdf" };
  if (startsWith(bytes, "PK\u0003\u0004")) {
    const zip = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const mimetype = zipEntry(zip, "mimetype", 64);
    if (mimetype && mimetype.toString("latin1").trim() === "application/epub+zip") return { type: "epub" };
    const types = zipEntry(zip, "[Content_Types].xml", 512 * 1024)?.toString("utf8") ?? "";
    for (const office of OFFICE) if (types.includes(`"${office.main}"`)) return { type: office.type };
  }
  return { error: GUIDE_FILE_REFUSE.kind(cleanFileName(name)) };
}

export const sha256Hex = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

export const objectKeyOf = (guideId: string, fileId: string): string => `guides/${guideId}/${fileId}`;

/**
 * `record` runs inside the transaction once the row exists; if the transaction fails, the stored bytes
 * are taken away again.
 */
export async function keepGuideFile<T>(
  run: <R>(work: (tx: Tx) => Promise<R>) => Promise<R>,
  input: { guideId: string; bytes: Uint8Array; name: string; type: GuideFileType; by: string | null },
  record: (tx: Tx, file: GuideFileRow) => Promise<T>,
): Promise<T> {
  const id = newId("gdf");
  const objectKey = objectKeyOf(input.guideId, id);
  await putObject(objectKey, Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength));
  try {
    return await run(async (tx) => {
      const [last] = await tx.select({ n: sql<number>`coalesce(max(${guideFiles.number}), 0)::int` }).from(guideFiles).where(eq(guideFiles.guideId, input.guideId));
      const [file] = await tx
        .insert(guideFiles)
        .values({ id, guideId: input.guideId, number: (last?.n ?? 0) + 1, objectKey, name: cleanFileName(input.name), type: input.type, bytes: input.bytes.length, sha256: sha256Hex(input.bytes), uploadedBy: input.by })
        .returning();
      return record(tx, file!);
    });
  } catch (err) {
    await deleteObject(objectKey).catch(() => {});
    throw err;
  }
}

/** One of a guide's files, or null. */
export async function guideFileOf(dbx: DbOrTx, guideId: string, fileId: string): Promise<GuideFileRow | null> {
  const [row] = await dbx.select().from(guideFiles).where(and(eq(guideFiles.guideId, guideId), eq(guideFiles.id, fileId))).limit(1);
  return row ?? null;
}

/** Newest first. */
export async function guideFilesOf(dbx: DbOrTx, guideId: string): Promise<GuideFileRow[]> {
  return dbx.select().from(guideFiles).where(eq(guideFiles.guideId, guideId)).orderBy(desc(guideFiles.number));
}

export const fileStream = (file: Pick<GuideFileRow, "objectKey">): ReadableStream<Uint8Array> => getObjectStream(file.objectKey);
