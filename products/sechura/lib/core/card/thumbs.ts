import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { fieldHidden } from "@/lib/access/decision";
import { one, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { objectStore } from "@/lib/storage";
import { DomainError, isDomainError } from "../errors";
import type { Id } from "../types";
import { readableCard } from "./access";

/**
 * Access is exactly `readFile`'s, checked on EVERY request before any bytes (or a 304) go out: the record
 * readable now and its field not hidden, else the same `not_found` as an unknown id.
 * The bytes' own signature must say JPEG, PNG, GIF, WebP or HEIF before the decoder sees them, whatever
 * the declared type, so SVG or another active format never reaches the image library. A PDF gets no
 * thumbnail: none can be drawn without running its contents.
 * Kept under `thumbs/<file id>/<size>.webp`; files are immutable, so one never goes stale.
 */
export type ThumbSize = "s" | "m" | "l";
/** Longest edge in px: about twice the card's cover box at each size, for sharp covers on high-density screens. */
export const THUMB_EDGE: Record<ThumbSize, number> = { s: 320, m: 480, l: 720 };
export const isThumbSize = (s: unknown): s is ThumbSize => s === "s" || s === "m" || s === "l";

/** The bytes are checked again by signature. */
export const IMAGE_TYPES: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/heic", "image/heif"]);

export interface ThumbSource { fileId: Id; sha256: string; storageKey: string }

const missing = () => new DomainError("not_found", "That file doesn't exist or you can't see it.");

/** Unknown, unreadable, hidden, or not an image: all `not_found`. */
export async function thumbnailSource(tx: Tx, actor: Actor, fileId: Id): Promise<ThumbSource> {
  if (!isUuid(fileId)) throw missing();
  const f = await one<{ record_id: Id; field_id: Id | null; content_type: string; sha256: string; storage_key: string }>(tx, sql`
    SELECT record_id, field_id, content_type, sha256, storage_key FROM file
    WHERE id = ${fileId} AND workspace_id = ${actor.principal.workspaceId}`);
  if (!f) throw missing();
  const { scope } = await readableCard(tx, actor, f.record_id).catch((e) => {
    throw isDomainError(e) && e.code === "not_found" ? missing() : e;
  });
  if (f.field_id && fieldHidden(scope, f.field_id)) throw missing();
  if (!IMAGE_TYPES.has(f.content_type)) throw missing();
  return { fileId, sha256: f.sha256, storageKey: f.storage_key };
}

/** Never the declared type. */
export function rasterSignature(b: Uint8Array): "jpeg" | "png" | "gif" | "webp" | "heif" | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b[0] === 0x89 && ascii(1, 4) === "PNG") return "png";
  if (ascii(0, 4) === "GIF8") return "gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  if (ascii(4, 8) === "ftyp" && ["heic", "heix", "hevc", "heim", "heis", "mif1", "msf1"].includes(ascii(8, 12))) return "heif";
  return null;
}

/** Strong validator for a thumbnail: the file's content hash and the size. */
export const thumbnailTag = (src: ThumbSource, size: ThumbSize) => `"t${size}-${src.sha256.slice(0, 32)}"`;

/**
 * Call only with a source from `thumbnailSource` (that is the access check), outside the read snapshot.
 * Null when the image can't be decoded.
 */
export async function thumbnailBytes(src: ThumbSource, size: ThumbSize): Promise<Buffer | null> {
  const store = objectStore();
  const key = `thumbs/${src.fileId}/${size}.webp`;
  try {
    return await store.get(key);
  } catch {
  }
  const original = await store.get(src.storageKey);
  const out = await render(original, size);
  if (!out) return null;
  try {
    await store.put(key, out);
  } catch {
    /* Made concurrently by another request: theirs is the same bytes. */
  }
  return out;
}

/** Null when they aren't a raster image the decoder can read. */
async function render(original: Uint8Array, size: ThumbSize): Promise<Buffer | null> {
  if (!rasterSignature(original)) return null;
  try {
    const { default: sharp } = await import("sharp");
    const edge = THUMB_EDGE[size];
    return await sharp(original, { limitInputPixels: 50_000_000, animated: false })
      .rotate() // Honours EXIF orientation, then drops the metadata.
      .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 72 })
      .toBuffer();
  } catch {
    return null;
  }
}

/** After the upload's transaction committed. A failure only leaves the first request to make them. */
export async function thumbnailsAtUpload(file: { id: Id; contentType: string }, bytes: Uint8Array): Promise<void> {
  if (!IMAGE_TYPES.has(file.contentType) || !rasterSignature(bytes)) return;
  const store = objectStore();
  for (const size of ["s", "m", "l"] as const) {
    const out = await render(bytes, size);
    if (!out) return;
    await store.put(`thumbs/${file.id}/${size}.webp`, out).catch(() => { });
  }
}
