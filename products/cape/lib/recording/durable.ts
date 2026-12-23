import { open } from "node:fs/promises";
import path from "node:path";

/**
 * `writeFile` returns with the bytes and the directory entry still in the page cache, and a host crash then loses a
 * file the database says is `imported`, fatal once the provider's copy is deleted. These fsync both.
 */
export async function syncDir(dir: string): Promise<void> {
  const handle = await open(dir, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}

export async function writeFileDurably(file: string, data: Uint8Array, mode = 0o600): Promise<void> {
  const handle = await open(file, "w", mode);
  try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); }
  await syncDir(path.dirname(file));
}

export async function syncFile(file: string): Promise<void> {
  const handle = await open(file, "r");
  try { await handle.sync(); } finally { await handle.close(); }
  await syncDir(path.dirname(file));
}
