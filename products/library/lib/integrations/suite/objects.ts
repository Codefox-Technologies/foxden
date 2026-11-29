/**
 * Every product's file bytes, kept here: what `/api/suite/objects/<key>`
 * does once the route has checked the product's signature (`verifyObjectRequest`). A product's object is its own
 * key naming a blob in Library's one store, so its bytes are stored once, backed up, swept and restored exactly as
 * a page's file is.
 *
 * - **Put** is write-once, as every product's local store always was: the bytes are staged against the hash the
 *   product signed (a body that hashes to anything else is refused before any row), committed as a blob, then
 *   named under the product's key in one transaction that holds the blob. A key already there answers `exists`;
 *   the blob it would have named stays unreferenced and the sweeper takes it.
 * - **Get** streams, with a single byte range, from the same store.
 * - **Delete** drops the name; the mark on the blob (0074's trigger) leaves the bytes to the sweeper, after the
 *   retention period, so a rollback snapshot that still names them still finds them.
 */
import type { LibraryObjectApp } from "@codefox/shared/storage/library-apps.ts";
import { and, eq } from "drizzle-orm";
import { Readable } from "node:stream";
import type { Db } from "@/lib/db/client";
import { suiteObjects } from "@/lib/db/schema";
import { BlobRefused, holdBlob, storeBlob } from "@/lib/files/blobs";
import { parseRange } from "@/lib/files/serve";
import { StoreRefusal, type BlobStore } from "@/lib/files/store";

export type ObjectRefusal = "exists" | "not_found" | "too_large" | "empty" | "hash_mismatch";

const STATUS: Record<ObjectRefusal, number> = { exists: 409, not_found: 404, too_large: 413, empty: 400, hash_mismatch: 400 };

export const objectRefusal = (error: ObjectRefusal): Response =>
  Response.json({ error }, { status: STATUS[error], headers: { "cache-control": "no-store" } });

export async function putSuiteObject(
  db: Db,
  store: BlobStore,
  input: { app: LibraryObjectApp; key: string; sha256: string; body: AsyncIterable<Uint8Array>; maxBytes: number },
): Promise<{ ok: true; hash: string; size: number } | { ok: false; error: ObjectRefusal }> {
  const existing = await db
    .select({ hash: suiteObjects.hash })
    .from(suiteObjects)
    .where(and(eq(suiteObjects.app, input.app), eq(suiteObjects.key, input.key)));
  if (existing.length) return { ok: false, error: "exists" };

  let blob;
  try {
    blob = await storeBlob(db, store, input.body, { maxBytes: input.maxBytes, expectHash: input.sha256 });
  } catch (err) {
    if (err instanceof StoreRefusal) return { ok: false, error: err.reason === "too-large" ? "too_large" : err.reason === "empty" ? "empty" : "hash_mismatch" };
    if (err instanceof BlobRefused) return { ok: false, error: "hash_mismatch" };
    throw err;
  }

  const named = await db.transaction(async (tx) => {
    await holdBlob(tx, store, blob);
    return tx
      .insert(suiteObjects)
      .values({ app: input.app, key: input.key, hash: blob.hash, size: blob.size })
      .onConflictDoNothing()
      .returning({ hash: suiteObjects.hash });
  });
  if (!named.length) return { ok: false, error: "exists" };
  return { ok: true, hash: blob.hash, size: blob.size };
}

async function find(db: Db, app: LibraryObjectApp, key: string) {
  const rows = await db
    .select({ hash: suiteObjects.hash, size: suiteObjects.size })
    .from(suiteObjects)
    .where(and(eq(suiteObjects.app, app), eq(suiteObjects.key, key)));
  return rows[0] ?? null;
}

const HEADERS = {
  "content-type": "application/octet-stream",
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
  "accept-ranges": "bytes",
};

/** HEAD and GET: the object's bytes (or only its size), streamed, with one byte range. */
export async function serveSuiteObject(
  db: Db,
  store: BlobStore,
  input: { app: LibraryObjectApp; key: string; request: Request; headOnly?: boolean },
): Promise<Response> {
  const object = await find(db, input.app, input.key);
  if (!object) return objectRefusal("not_found");
  // The size rides in a header of its own as well: Next.js 16.4.5 drops content-length (and content-encoding)
  // from every route handler response, so a product asking HEAD for a size would read none.
  const headers = { ...HEADERS, etag: `"${object.hash}"`, "x-object-size": String(object.size) };
  if (input.headOnly) return new Response(null, { status: 200, headers: { ...headers, "content-length": String(object.size) } });
  const range = parseRange(input.request.headers.get("range"), object.size);
  if (range === "unsatisfiable") return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${object.size}` } });
  const stream = await store.read(object.hash, range);
  const body = Readable.toWeb(stream as Readable) as ReadableStream<Uint8Array>;
  if (!range) return new Response(body, { status: 200, headers: { ...headers, "content-length": String(object.size) } });
  return new Response(body, {
    status: 206,
    headers: { ...headers, "content-length": String(range.end - range.start + 1), "content-range": `bytes ${range.start}-${range.end}/${object.size}` },
  });
}

/** Drops the product's name for the bytes; nothing there is not an error. */
export async function deleteSuiteObject(db: Db, input: { app: LibraryObjectApp; key: string }): Promise<void> {
  await db.delete(suiteObjects).where(and(eq(suiteObjects.app, input.app), eq(suiteObjects.key, input.key)));
}
