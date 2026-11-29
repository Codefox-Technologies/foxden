import "server-only";
import { botServiceUrls } from "./bot/fleet";
import { listMeetingBotRefs } from "./db";
import { botServiceSecret } from "./deployment";
import { deleteRecordingFile } from "./recording-proxy";

/**
 * Remove screen recordings whose meeting no longer exists.
 *
 * A meeting delete removes its videos straight away, best-effort. This sweep
 * is what makes that a guarantee: it catches a video whose instance was down
 * at delete time, whose instance has since been retired, or that was left by a
 * delete from before deletes removed videos at all.
 *
 * A file is an orphan only when all three hold: no meeting names its bot id
 * (the stem up to the first `-`; bot ids are `bot_<hex>`, never hyphenated),
 * no meeting still lists its recording id (the part after the `-` — the one
 * link a rejoined meeting keeps to an earlier bot's unstamped file), and it is
 * older than the grace period. A recording is only started after its meeting
 * row carries the bot id; the hour is slack for anything unforeseen.
 */

const GRACE_MS = 60 * 60 * 1000;
const FIRST_RUN_MS = 5 * 60 * 1000;
const EVERY_MS = 6 * 60 * 60 * 1000;

export function orphanStems(
  files: { stem: string; mtimeMs: number }[],
  live: { botIds: Set<string>; recordingIds: Set<string> },
  now: number,
): string[] {
  return files
    .filter((f) => {
      // Re-checked here, not trusted from the lister: the stem goes into a
      // DELETE URL, so only the shape we mint may pass.
      if (typeof f.stem !== "string" || !/^[A-Za-z0-9_-]+$/.test(f.stem)) return false;
      const dash = f.stem.indexOf("-");
      const botId = dash === -1 ? f.stem : f.stem.slice(0, dash);
      const recId = dash === -1 ? null : f.stem.slice(dash + 1);
      if (live.botIds.has(botId)) return false;
      if (recId && live.recordingIds.has(recId)) return false;
      return now - f.mtimeMs > GRACE_MS;
    })
    .map((f) => f.stem);
}

export async function sweepOrphanRecordings(now = Date.now()): Promise<{ removed: number; failed: number }> {
  const refs = await listMeetingBotRefs();
  if (!refs) return { removed: 0, failed: 0 };
  const secret = botServiceSecret();
  const origins = [...new Set([...botServiceUrls(), ...refs.origins.map((o) => o.replace(/\/$/, ""))])];
  let removed = 0;
  let failed = 0;
  for (const origin of origins) {
    const res = await fetch(`${origin}/recordings`, {
      headers: secret ? { "X-Bot-Secret": secret } : {},
      cache: "no-store",
    }).catch(() => null);
    // Unreachable, retired, or too old to list: nothing to decide here, and
    // the next pass asks again.
    if (!res?.ok) continue;
    const body = (await res.json().catch(() => null)) as { recordings?: { stem: string; mtimeMs: number }[] } | null;
    for (const stem of orphanStems(body?.recordings ?? [], refs, now)) {
      if (await deleteRecordingFile(origin, stem)) removed++;
      else failed++;
    }
  }
  if (removed || failed) console.log(`[recording-sweep] removed=${removed} failed=${failed}`);
  return { removed, failed };
}

let started = false;

/** Started once from instrumentation.ts; a no-op on every later call. */
export function startRecordingSweepLoop(): void {
  if (started) return;
  started = true;
  const tick = () => void sweepOrphanRecordings().catch(() => {});
  setTimeout(tick, FIRST_RUN_MS).unref();
  setInterval(tick, EVERY_MS).unref();
}
