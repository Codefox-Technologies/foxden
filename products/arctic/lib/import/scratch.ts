import "server-only";
import { mkdir, readdir, rm, stat, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importStatesByIds } from "../db";

/**
 * The import's scratch space: one directory per meeting under `IMPORT_DIR`
 * (else the OS temp dir), holding the upload, the downloaded source and the
 * converted audio while the job runs. Nothing here is kept: the queue removes
 * a meeting's directory when its job ends, a failed upload keeps `upload.bin`
 * a day so Retry needs no second upload, and the sweep removes the rest.
 */

/** A file must fit with this much left over, so a big import cannot fill the disk the database shares. */
export const SCRATCH_HEADROOM_BYTES = 1024 * 1024 * 1024;
/** How long a failed upload keeps its file for Retry. */
export const FAILED_UPLOAD_KEEP_MS = 24 * 60 * 60 * 1000;
/** A directory younger than this is never swept: its row may not be written yet. */
const SWEEP_GRACE_MS = 60 * 60 * 1000;

export const NOT_ENOUGH_SPACE = "There is not enough free disk space on the server for this file.";

export class ScratchSpaceError extends Error {
  constructor() {
    super(NOT_ENOUGH_SPACE);
    this.name = "ScratchSpaceError";
  }
}

export function importRoot(): string {
  return process.env.IMPORT_DIR?.trim() || join(tmpdir(), "arctic-imports");
}

/** A meeting id is `m_` plus hex; anything else never reaches the file system. */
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

/** Free bytes where the scratch space lives. */
export async function freeScratchBytes(): Promise<number> {
  await mkdir(importRoot(), { recursive: true });
  const s = await statfs(importRoot());
  return Number(s.bavail) * Number(s.bsize);
}

/** Refuse a file the disk cannot hold with headroom to spare. */
export async function assertScratchSpace(bytes: number): Promise<void> {
  const free = await freeScratchBytes();
  if (bytes + SCRATCH_HEADROOM_BYTES > free) throw new ScratchSpaceError();
}

/**
 * Remove scratch directories no live import owns: no meeting row, a finished
 * one, or a failed one past its day. A failed upload still inside its day
 * keeps its directory (Retry). Run at boot; best effort.
 */
export async function sweepScratch(now = Date.now()): Promise<number> {
  let names: string[];
  try {
    // The scratch directory is runtime data, never part of the build: keep the tracer out of it.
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
 * Sweep now, then hourly, the shape of the recording sweep's loop: a failed
 * upload's kept bytes go once their 24 hours are up even on a server that
 * never restarts. Started once, after boot recovery has re-queued what it will.
 */
export function startScratchSweepLoop(): void {
  if (globalForSweep.__importSweepStarted) return;
  globalForSweep.__importSweepStarted = true;
  const tick = () => void sweepScratch().catch(() => {});
  tick();
  setInterval(tick, SWEEP_EVERY_MS).unref();
}
