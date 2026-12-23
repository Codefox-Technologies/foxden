import { readFile } from "node:fs/promises";
import path from "node:path";
import { productObjectStore } from "@codefox/shared/storage/product.ts";
import { isObjectKey } from "@codefox/shared/storage/library-wire.ts";
import { proposalsDir } from "@/config/env";

/**
 * In Library whenever the box links the two (`LIBRARY_ORIGIN` + `LIBRARY_FILES_SECRET`), on the uploads
 * volume only standalone; files written before the switch are still read from the volume. Write-once: a
 * version's bytes are never replaced, only a new version added.
 */
export const documentStore = productObjectStore("fennec", { dir: () => proposalsDir(), env: () => process.env });

/** Both ids are generated, so no part of a key is ever typed by anybody. */
export function storeKeyFor(documentId: string, versionId: string): string {
  return `documents/${documentId}/${versionId}`;
}

/**
 * The original's extension is kept only when it is plain letters and digits, so the name is always a valid
 * store key.
 */
export function storedNameFor(id: string, originalName: string): string {
  const ext = path.extname(originalName);
  return /^\.[A-Za-z0-9]{1,10}$/.test(ext) ? `${id}${ext}` : id;
}

export async function saveStoredFile(storedName: string, bytes: Buffer): Promise<void> {
  await documentStore.putObject(path.basename(storedName), bytes);
}

/**
 * Null when they are gone. `basename` keeps a tampered row inside the store. An older name that is not a
 * valid key is read from the volume.
 */
export async function readStoredFile(storedName: string): Promise<Buffer | null> {
  const key = path.basename(storedName);
  try {
    return isObjectKey(key) ? await documentStore.getObject(key) : await readFile(path.join(proposalsDir(), key));
  } catch {
    return null;
  }
}
