/**
 * What a bot leaves in config.debugDir (/app/debug, bind-mounted to the
 * host's ./bot-debug[-N]) for an operator to read after the fact, and the
 * pruning that keeps that directory from growing for ever.
 *
 * Every function here is best-effort and never rejects: they run on a failed
 * join or at worker start, where a rejection would either mask the error that
 * actually ended the call or stop a bot that would otherwise have joined.
 */
import { mkdirSync } from "node:fs";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join as joinPath } from "node:path";
import type { CDPSession, Page } from "playwright";
import { config } from "../config.js";
import { withTimeout, withTimeoutResult } from "./async.js";

/** A page snapshot that has not arrived by now is abandoned; the join error is waiting. */
export const SNAPSHOT_TIMEOUT_MS = 5_000;
/** Bound on detaching the snapshot's CDP session, which a wedged page can also stall. */
export const SNAPSHOT_DETACH_MS = 1_000;
/** A larger snapshot is not written: a lobby is far smaller, so this is a page full of inlined media. */
export const SNAPSHOT_MAX_BYTES = 5 * 1024 * 1024;
/** Debug files older than this are removed at worker start. */
export const DEBUG_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** After the age pass, the oldest files go until the directory is back under this. */
export const DEBUG_MAX_BYTES = 200 * 1024 * 1024;

/**
 * Save a screenshot of whatever the bot is looking at, as `<name>.png`. Used
 * on a failed join, at the end of every call (`-end`) and when speaker
 * attribution is stuck (`-speaker`).
 */
export async function captureDebugShot(page: Page, name: string): Promise<void> {
  try {
    mkdirSync(config.debugDir, { recursive: true });
    const path = joinPath(config.debugDir, `${name}.png`);
    await page.screenshot({ path, fullPage: true });
    console.error(`[${name}] saved debug screenshot to ${path}`);
  } catch {
    /* best-effort; never mask the original error */
  }
}

/**
 * Save the page itself as `<name>.mhtml` (DOM, styles and frames in one file
 * Chrome opens offline), so a selector that drifted can be read rather than
 * guessed at from pixels. Join failures only: in a call the page carries the
 * live captions and chat, and those are not left on disk. Bounded at
 * SNAPSHOT_TIMEOUT_MS, not written over SNAPSHOT_MAX_BYTES, and the CDP
 * session is always detached.
 */
export async function captureDebugSnapshot(page: Page, name: string): Promise<void> {
  // Held in an object rather than a `let`: the session is set inside take(),
  // which the finally below cannot see through.
  const cdp: { session?: CDPSession; finished?: boolean } = {};
  const take = async (): Promise<string> => {
    const session = await page.context().newCDPSession(page);
    // Opened after the deadline: the finally below has already run, so detach here.
    if (cdp.finished) {
      void detachWithin(session);
      throw new Error("opened after the deadline");
    }
    cdp.session = session;
    const { data } = await session.send("Page.captureSnapshot", { format: "mhtml" });
    return data;
  };
  try {
    // A refusal comes back as its Error, so the log can tell it from a timeout.
    const data = await withTimeoutResult<string | Error | null>(
      take().catch((err: unknown) => (err instanceof Error ? err : new Error(String(err)))),
      SNAPSHOT_TIMEOUT_MS,
      null,
    );
    if (data === null) {
      console.warn(`[${name}] page snapshot skipped: none within ${SNAPSHOT_TIMEOUT_MS / 1000} s`);
      return;
    }
    if (data instanceof Error) throw data;
    const bytes = Buffer.byteLength(data);
    if (bytes > SNAPSHOT_MAX_BYTES) {
      console.warn(`[${name}] page snapshot skipped: ${bytes} bytes is over the ${SNAPSHOT_MAX_BYTES} byte cap`);
      return;
    }
    await mkdir(config.debugDir, { recursive: true });
    const path = joinPath(config.debugDir, `${name}.mhtml`);
    await writeFile(path, data);
    console.error(`[${name}] saved page snapshot to ${path} (${bytes} bytes)`);
  } catch (err) {
    console.warn(`[${name}] page snapshot not saved: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    cdp.finished = true;
    if (cdp.session) await detachWithin(cdp.session);
  }
}

/** Detach, bounded and never rejecting, a synchronous throw included. */
function detachWithin(session: CDPSession): Promise<void> {
  return withTimeout(
    Promise.resolve().then(() => session.detach()),
    SNAPSHOT_DETACH_MS,
  );
}

/**
 * Everything worth keeping from a join that threw: the screenshot always, and
 * the page snapshot unless the join was cancelled, in which case cleanup() is
 * already closing this page and the failure is ours, not the meeting's.
 */
export async function captureJoinFailure(page: Page, botId: string, signal: AbortSignal): Promise<void> {
  await captureDebugShot(page, botId);
  if (!signal.aborted) await captureDebugSnapshot(page, botId);
}

export interface PruneResult {
  removed: number;
  freedBytes: number;
}

/**
 * Remove debug files older than DEBUG_MAX_AGE_MS, then the oldest of the rest
 * while the directory holds more than DEBUG_MAX_BYTES. Top-level regular files
 * only: a subdirectory is a one-shot claim (csrcTrace.ts's topology trace,
 * whose claim file is what stops a second capture), so it is left alone, and
 * so are symlinks. A missing directory is a no-op. Never rejects.
 */
export async function pruneDebugDir(dir: string, now: number = Date.now()): Promise<PruneResult> {
  const result: PruneResult = { removed: 0, freedBytes: 0 };
  let names: string[];
  try {
    names = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name);
  } catch {
    return result;
  }
  const files: Array<{ path: string; size: number; mtimeMs: number }> = [];
  for (const name of names) {
    const path = joinPath(dir, name);
    try {
      const s = await stat(path);
      files.push({ path, size: s.size, mtimeMs: s.mtimeMs });
    } catch {
      /* gone already: another worker pruned it */
    }
  }
  const remove = async (file: { path: string; size: number }): Promise<void> => {
    try {
      await rm(file.path, { force: true });
      result.removed += 1;
      result.freedBytes += file.size;
    } catch {
      /* best-effort */
    }
  };
  const kept: typeof files = [];
  for (const file of files) {
    if (now - file.mtimeMs > DEBUG_MAX_AGE_MS) await remove(file);
    else kept.push(file);
  }
  kept.sort((a, b) => a.mtimeMs - b.mtimeMs);
  let total = kept.reduce((sum, f) => sum + f.size, 0);
  for (const file of kept) {
    if (total <= DEBUG_MAX_BYTES) break;
    await remove(file);
    total -= file.size;
  }
  return result;
}
