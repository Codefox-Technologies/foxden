import "server-only";
import { mkdir, readdir, rm, stat, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importStatesByIds } from "../db";

/**
 * One directory per meeting under `IMPORT_DIR`, else the OS temp dir. Nothing is kept: the queue removes it
 * when the job ends, and a failed upload keeps `upload.bin` a day for Retry.
 */

export const FAILED_UPLOAD_KEEP_MS = 24 * 60 * 60 * 1000;
/** Never sweep a younger directory: its row may not be written yet. */
const SWEEP_GRACE_MS = 60 * 60 * 1000;

export const NOT_ENOUGH_SPACE = "There is not enough free disk space on the server for this file.";

function importRoot(): string {
  return process.env.IMPORT_DIR?.trim() || join(tmpdir(), "arctic-imports");
}

/** `m_` plus hex; anything else never reaches the file system. */
function safeId(meetingId: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(meetingId)) throw new Error("invalid meeting id");
  return meetingId;
}

export function meetingDir(meetingId: string): string {
  return join(importRoot(), safeId(meetingId));
}

export function uploadFilePath(meetingId: string): string {
  return join(meetingDir(meetingId), "upload.bin");
}

export async function ensureMeetingDir(meetingId: string): Promise<string> {
  const dir = meetingDir(meetingId);
  await mkdir(dir, { recursive: true });
  return dir;
}

export async function removeMeetingDir(meetingId: string): Promise<void> {
  await rm(meetingDir(meetingId), { recursive: true, force: true });
}

export async function freeScratchBytes(): Promise<number> {
  await mkdir(importRoot(), { recursive: true });
  const s = await statfs(importRoot());
  return Number(s.bavail) * Number(s.bsize);
}

/** No meeting row, a finished one, or a failed one past its day. Best effort. */
export async function sweepScratch(now = Date.now()): Promise<number> {
  let names: string[];
  try {
    // The scratch directory is runtime data: keep the build's tracer out of it.
    names = await readdir(/*turbopackIgnore: true*/ importRoot());
  } catch {
    return 0;
  }
  const states = await importStatesByIds(names);
  let removed = 0;
  for (const name of names) {
    try {
      const dir = join(importRoot(), name);
      const info = await stat(dir);
      if (!info.isDirectory() || now - info.mtimeMs < SWEEP_GRACE_MS) continue;
      const row = states.get(name);
      const live =
        !!row &&
        (row.state !== "done" &&
          (row.state !== "failed" || now - Date.parse(row.updatedAt || "0") < FAILED_UPLOAD_KEEP_MS));
      if (live) continue;
      await rm(dir, { recursive: true, force: true });
      removed++;
    } catch (err) {
      console.warn(`[import] could not sweep ${name}:`, err instanceof Error ? err.message : err);
    }
  }
  return removed;
}

const SWEEP_EVERY_MS = 60 * 60_000;
const globalForSweep = globalThis as unknown as { __importSweepStarted?: boolean };

/**
 * At once and then hourly, so kept bytes go after 24 hours on a server that never restarts. Started once,
 * after boot recovery.
 */
export function startScratchSweepLoop(): void {
  if (globalForSweep.__importSweepStarted) return;
  globalForSweep.__importSweepStarted = true;
  const tick = () => void sweepScratch().catch(() => {});
  tick();
  setInterval(tick, SWEEP_EVERY_MS).unref();
}
