import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * What the box's backups last did, as `deploy/backup.sh` stamps it on the recordings volume (`<STORAGE_DIR>/.backup/
 * <mode>.json`: `recordings` after each copy off the box, `verify` after each cryptcheck, `db` after each dump). The app
 * cannot see the box's `CAPE_RECORDINGS_REMOTE` — it is not passed to app or engine — so these stamps are the only
 * honest source for "are recordings copied off this server", which Admin used to answer from BACKUP_RCLONE_REMOTE
 * (the database dumps' remote). Read only; an absent or unreadable stamp is null, never a guess.
 */
export interface BackupStamps {
  recordings: { at: string; remote: string | null } | null;
  verify: { at: string; result: string | null } | null;
  db: { at: string; offbox: boolean } | null;
}

async function stamp(dir: string, mode: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path.join(dir, ".backup", `${mode}.json`), "utf8"));
    return parsed && typeof parsed === "object" && typeof (parsed as { at?: unknown }).at === "string" ? parsed as Record<string, unknown> : null;
  } catch { return null; }
}

export async function readBackupStamps(storageDir: string): Promise<BackupStamps> {
  const [recordings, verify, db] = await Promise.all([stamp(storageDir, "recordings"), stamp(storageDir, "verify"), stamp(storageDir, "db")]);
  const str = (v: unknown) => typeof v === "string" ? v : null;
  return {
    recordings: recordings ? { at: recordings.at as string, remote: str(recordings.remote) } : null,
    verify: verify ? { at: verify.at as string, result: str(verify.result) } : null,
    db: db ? { at: db.at as string, offbox: db.offbox === true } : null,
  };
}
