import type { Env } from "@/lib/config/env";
import type { BackupStamps } from "@/lib/recording/backup-stamps";

/**
 * AI may be switched on only while this is green or provider deletion is off: it must never make a lost disk lose
 * more. The facts are what `deploy/backup.sh --recordings` stamps on the volume, never BACKUP_RCLONE_REMOTE, which is
 * the database's and copies no recording. Nothing records a tried restore, so the row is never green.
 */
export interface BackupsRow { key: "backups"; label: string; tone: "on" | "warn" | "danger"; word: string; why: string; fix: string | null }

const COPY_FIX = "On the server, set CAPE_RECORDINGS_REMOTE and schedule deploy/backup.sh --recordings";
/** backup.sh stamps `date -Is`, the box's own offset: shown in UTC, as the checklist's other times are. */
const when = (iso: string) => { const t = Date.parse(iso); return Number.isNaN(t) ? iso : `${new Date(t).toISOString().replace("T", " ").slice(0, 16)} UTC`; };

export function backupsRow(e: Pick<Env, "CAPE_PROVIDER_RECORDING_DELETE">, stamps: BackupStamps | null = null): BackupsRow {
  const deleting = e.CAPE_PROVIDER_RECORDING_DELETE !== "off", copied = stamps?.recordings ?? null;
  const where = copied ? `Recordings were last copied off this server at ${when(copied.at)}${copied.remote ? ` (to ${copied.remote})` : ""}, but no restore has been tried`
    : stamps ? "No copy of the recordings off this server is on record (deploy/backup.sh --recordings stamps each one)"
    : "Whether recordings are copied off this server isn't known here";
  return deleting ? { key: "backups", label: "Recordings backed up", tone: "danger", word: "Problem", why: `${where}, and the phone provider's copies are deleted after import`,
    fix: copied ? "Try a restore from the backup" : `${COPY_FIX}, then try a restore` }
    : { key: "backups", label: "Recordings backed up", tone: "warn", word: "Attention", why: `${where}; the phone provider keeps its own copies`,
      fix: copied ? "Try a restore from the backup" : COPY_FIX };
}
