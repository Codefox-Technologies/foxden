import type { Env } from "@/lib/config/env";
import type { BackupStamps } from "@/lib/recording/backup-stamps";

/**
 * Settings → Provider's row 7, "Recordings backed up" (plan 05 B5: red while no restore has been tried and the provider's
 * copies are deleted). Read twice: by both drivers' health checklists, and by Settings → AI, which may be switched on only
 * while this is green or provider deletion is off (plan 05 A5 — enabling AI must never make a lost disk lose more).
 *
 * Whether recordings leave the box is the box's `deploy/backup.sh --recordings` (to CAPE_RECORDINGS_REMOTE, which app
 * and engine are never given), so the checklist reads what that script stamps on the recordings volume
 * (`lib/recording/backup-stamps.ts`). It said "STORAGE_DIR is copied off this server" from BACKUP_RCLONE_REMOTE before —
 * the database dumps' remote, which copies no recording. Without the stamps (Settings → AI's synchronous gate) it says it
 * cannot tell, rather than guessing. Nothing records a tried restore yet, so the row is never green.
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
