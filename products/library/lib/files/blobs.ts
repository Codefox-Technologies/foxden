/**
 * Where bytes and rows meet (design §15.3). The store (`store.ts`) knows bytes; `blobs` and `blob_refs`
 * (0001, 0005) know who uses them. The order, which is the whole of rule 1 ("bytes before references"):
 *
 * 1. `storeBlob` stages the bytes (hashed, flushed, verified), then commits the `blobs` row on its own,
 *    unreferenced: a blob row with no reference is collectable, so a crash from here on leaves
 *    something the sweeper removes, never a reference without bytes. Committing the row also moves an
 *    old unreferenced blob's `unreferenced_since` to now, so the sweeper's re-check under the row lock
 *    no longer finds it past the retention period.
 * 2. Only then are the bytes placed in the store under their hash.
 * 3. The referrer's transaction calls `holdBlob` before it writes a reference: it locks the row and
 *    checks the bytes are there. While that transaction holds the row, the sweeper (which deletes bytes
 *    only under the same row's `FOR UPDATE`) cannot take them.
 *
 * Concurrent uploads of the same bytes each stage their own copy, share one row, and place over each
 * other: the store holds the bytes once.
 */
import { open } from "node:fs/promises";
import { isUtf8 } from "node:buffer";
import { sql } from "drizzle-orm";
import type { Db, Tx } from "@/lib/db/client";
import type { BlobStore } from "./store";

export interface StoredBlob {
  hash: string;
  size: number;
  /** Sniffed from the bytes, never taken from a name or a sender: the same bytes always have the same type. */
  contentType: string;
}

export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** The bytes' type: what `file-type` recognises, else UTF-8 text, else opaque bytes. */
async function sniff(file: string): Promise<string> {
  // Loaded on first use: the write path imports this module for `referenceFromVersion` alone.
  const { fileTypeFromFile } = await import("file-type");
  const known = await fileTypeFromFile(file);
  if (known) return known.mime;
  const handle = await open(file, "r");
  try {
    const head = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    // A multi-byte character cut at the end of the window is still text.
    const sample = head.subarray(0, bytesRead);
    return isUtf8(sample) || isUtf8(sample.subarray(0, Math.max(0, bytesRead - 3))) ? "text/plain" : "application/octet-stream";
  } finally {
    await handle.close();
  }
}

export class BlobRefused extends Error {
  constructor(message: string) {
    super(message);
  }
}

/**
 * Steps 1 and 2: the bytes in the store and their row committed, unreferenced, ready for a referrer.
 * `accept` sees the sniffed type first: refused bytes are dropped before any row or placement.
 */
export async function storeBlob(
  db: Db,
  store: BlobStore,
  body: AsyncIterable<Uint8Array>,
  opts: { maxBytes: number; expectHash?: string; accept?: (contentType: string) => string | null },
): Promise<StoredBlob> {
  const staged = await store.stage(body, opts);
  try {
    const contentType = await sniff(staged.path);
    const refusal = opts.accept?.(contentType);
    if (refusal) throw new BlobRefused(refusal);
    await db.execute(sql`
      INSERT INTO blobs (hash, size, content_type) VALUES (${staged.hash}, ${staged.size}, ${contentType})
      ON CONFLICT (hash) DO UPDATE SET unreferenced_since = CASE WHEN blobs.unreferenced_since IS NULL THEN NULL ELSE now() END`);
    await staged.place();
    return { hash: staged.hash, size: staged.size, contentType };
  } finally {
    await staged.discard();
  }
}

/**
 * Step 3, in the referrer's transaction before it writes the reference: the row held until commit, and
 * the bytes checked present and whole. Throws (rolling the referrer back) when they are not.
 *
 * Held `FOR NO KEY UPDATE`, not `FOR SHARE`: the reference's trigger updates this row when the blob was
 * unreferenced, and two referrers each holding a share would each wait for the other's to go. So two
 * referrers of one blob queue on it; the foreign key's own lock does not conflict with this one.
 */
export async function holdBlob(tx: Tx, store: BlobStore, blob: { hash: string; size: number }): Promise<void> {
  const rows = (await tx.execute(sql`SELECT size FROM blobs WHERE hash = ${blob.hash} FOR NO KEY UPDATE`)) as unknown as Array<{ size: string | number }>;
  if (!rows.length || Number(rows[0]!.size) !== blob.size) throw new Error(`file store: blob ${blob.hash} has no row to refer to`);
  if ((await store.size(blob.hash)) !== blob.size) throw new Error(`file store: blob ${blob.hash} is not in the store whole; nothing was saved`);
}

/** A page's own reference to a hash (a doc's dropped-in image), made once. The caller has held the blob. */
export async function referenceFromPage(tx: Tx, ref: { organisationId: string; pageId: string; hash: string }): Promise<void> {
  await tx.execute(sql`
    INSERT INTO blob_refs (hash, organisation_id, page_id) VALUES (${ref.hash}, ${ref.organisationId}, ${ref.pageId})
    ON CONFLICT (page_id, hash) WHERE page_id IS NOT NULL DO NOTHING`);
}

/** A version's reference to its own bytes, written by `insertVersion` in the transaction that makes it. */
export async function referenceFromVersion(tx: Tx, ref: { organisationId: string; versionId: string; hash: string }): Promise<void> {
  await tx.execute(sql`
    INSERT INTO blob_refs (hash, organisation_id, version_id) VALUES (${ref.hash}, ${ref.organisationId}, ${ref.versionId})
    ON CONFLICT (version_id, hash) WHERE version_id IS NOT NULL DO NOTHING`);
}
