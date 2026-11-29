import { open } from "node:fs/promises";
import path from "node:path";

/**
 * Review EA B4: a stored recording is durable only once its bytes AND its
 * directory entry have reached the disk. `writeFile` returns with both still in
 * the page cache, and a host crash then loses a file the database already says
 * is `imported` — fatal once the provider's copy has been deleted on the
 * strength of it. These fsync both.
 */
export async function syncDir(dir: string): Promise<void> {
  const handle = await open(dir, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}

/** Write `data` to `file` and fsync the file and its directory before returning. */
export async function writeFileDurably(file: string, data: Uint8Array, mode = 0o600): Promise<void> {
  const handle = await open(file, "w", mode);
  try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); }
  await syncDir(path.dirname(file));
}

/** Fsync an existing file and its directory (a file an earlier import wrote without it). */
export async function syncFile(file: string): Promise<void> {
  const handle = await open(file, "r");
  try { await handle.sync(); } finally { await handle.close(); }
  await syncDir(path.dirname(file));
}
