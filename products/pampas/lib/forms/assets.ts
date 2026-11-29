import { randomUUID } from "node:crypto";
import { fileTypeFromBuffer } from "file-type";
import { and, inArray, lt, sql } from "drizzle-orm";
import { formAssets } from "@/lib/db/schema";
import { deleteObject, getObject, putObject } from "@/lib/storage";

/**
 * Theme and cover images an admin uploads in the builder (logo, background,
 * page and screen covers). The object lives at `assets/<formId>/<name>` and
 * its public path names both, so serving it is a storage read; the
 * `form_assets` row (migration 0020) exists only so the sweep below can find
 * the ones nothing uses. Every byte the browser gets is a sharp re-encode (metadata
 * dropped), of a type sniffed from the bytes, never the declared one.
 */
export const MAX_ASSET_BYTES = 5 * 1024 * 1024;
/** lib/files/process.ts's cap, not imported: that module opens the database at import. */
const PIXEL_LIMIT = 80_000_000;

/** Sniffed mime → stored extension. SVG is absent on purpose: it can carry script. */
const EXTENSION: Record<string, Extension> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};
type Extension = "png" | "jpg" | "webp" | "gif";
const MIME: Record<Extension, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

const FORM_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ASSET_NAME = /^[0-9a-f]{32}\.(png|jpg|webp|gif)$/;

export type StoreAssetResult =
  | { ok: true; path: string; key: string }
  | { ok: false; code: "asset_too_large" | "asset_type_unsupported" | "asset_unreadable" };

export async function storeAsset(formId: string, bytes: Uint8Array): Promise<StoreAssetResult> {
  if (bytes.length > MAX_ASSET_BYTES) return { ok: false, code: "asset_too_large" };
  if (!FORM_ID.test(formId)) return { ok: false, code: "asset_unreadable" };
  const sniffed = await fileTypeFromBuffer(bytes);
  const ext = sniffed ? EXTENSION[sniffed.mime] : undefined;
  if (!ext) return { ok: false, code: "asset_type_unsupported" };

  let clean: Buffer;
  try {
    clean = await reencode(bytes, ext);
  } catch {
    return { ok: false, code: "asset_unreadable" };
  }
  const name = `${randomUUID().replace(/-/g, "")}.${ext}`;
  const key = `assets/${formId}/${name}`;
  await putObject(key, clean);
  return { ok: true, path: `/api/public/assets/${formId}/${name}`, key };
}

/** Remembers a stored asset so `sweepUnusedAssets` can find it. The id is the name's random part. */
export async function recordAsset(formId: string, key: string): Promise<void> {
  const { db } = await import("@/lib/db/client"); // lazy: the client reads env() at import, and storeAsset's unit test has no database
  const id = key.slice(key.lastIndexOf("/") + 1, key.lastIndexOf("."));
  await db.insert(formAssets).values({ id, formId, storageKey: key });
}

/** An upload not yet saved into the definition is safe this long. */
export const ASSET_GRACE_MS = 24 * 3_600_000;
const ASSET_SWEEP_BATCH = 500;

/**
 * Deletes, a batch per run, the recorded assets past the grace day whose `<formId>/<name>` appears in no form's
 * working definition and no version's, whichever form it was uploaded to (substring of the JSON text, so absolute URLs and
 * relative paths both count). Object first, then the row: a missing object is fine, any other storage failure keeps
 * the row for the next run. Returns how many went.
 */
export async function sweepUnusedAssets(now = new Date()): Promise<number> {
  // ponytail: strpos over every old asset's definitions each run; index the URLs if forms grow to thousands of versions.
  const { db } = await import("@/lib/db/client");
  const needle = sql`substr(${formAssets.storageKey}, 8)`; // past "assets/"
  const rows = await db
    .select({ id: formAssets.id, storageKey: formAssets.storageKey })
    .from(formAssets)
    .where(and(
      lt(formAssets.createdAt, new Date(now.getTime() - ASSET_GRACE_MS)),
      // Any form's, not only its own: a duplicate or import keeps pointing at the source form's asset.
      sql`NOT EXISTS (SELECT 1 FROM forms f WHERE strpos(f.working_definition::text, ${needle}) > 0)`,
      sql`NOT EXISTS (SELECT 1 FROM form_versions v WHERE strpos(v.definition::text, ${needle}) > 0)`,
    ))
    .limit(ASSET_SWEEP_BATCH);
  const gone: string[] = [];
  await Promise.all(rows.map(async (r) => {
    try {
      await deleteObject(r.storageKey);
      gone.push(r.id);
    } catch {
      // kept: retried next run
    }
  }));
  if (gone.length > 0) await db.delete(formAssets).where(inArray(formAssets.id, gone));
  return gone.length;
}

/** The stored bytes and their type, or null for a name this module never wrote. */
export async function readAsset(formId: string, name: string): Promise<{ bytes: Buffer; mime: string } | null> {
  if (!FORM_ID.test(formId) || !ASSET_NAME.test(name)) return null;
  try {
    const bytes = await getObject(`assets/${formId}/${name}`);
    return { bytes, mime: MIME[name.slice(name.lastIndexOf(".") + 1) as Extension] };
  } catch {
    return null;
  }
}

async function reencode(bytes: Uint8Array, ext: Extension): Promise<Buffer> {
  const sharp = (await import("sharp")).default;
  // withMetadata() is never called, so EXIF, GPS and ICC are dropped.
  const pipeline = sharp(bytes, { animated: ext === "gif" || ext === "webp", limitInputPixels: PIXEL_LIMIT });
  if (ext === "jpg") pipeline.rotate(); // bake the phone's orientation into the pixels before EXIF goes
  return pipeline.toFormat(ext === "jpg" ? "jpeg" : ext).toBuffer();
}
