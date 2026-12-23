import "server-only";
import { botServiceUrls } from "./bot/fleet";
import { listMeetingBotRefs } from "./db";
import { botServiceSecret } from "./deployment";
import { deleteRecordingFile } from "./recording-proxy";
import { sweepKeptAudio } from "./retranscribe-queue";

/**
 * Removes the videos a delete could not reach. A file is an orphan only when no meeting names its bot id (the
 * stem up to the first `-`), no meeting lists its recording id (the rest: the only link to a rejoined
 * meeting's earlier file), and it is older than the grace period.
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
      // Checked again, never trusted: the stem goes into a DELETE URL.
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
    // Unreachable, retired or too old to list: ask again on the next pass.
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

/** Does nothing on a second call. */
export function startRecordingSweepLoop(): void {
  if (started) return;
  started = true;
  const tick = () => void sweepOrphanRecordings().catch(() => {});
  const keptAudio = () =>
    void sweepKeptAudio().catch((err) => console.error("[recording-sweep] kept audio:", err instanceof Error ? err.message : err));
  setTimeout(keptAudio, FIRST_RUN_MS).unref();
  setInterval(keptAudio, GRACE_MS).unref();
  setTimeout(tick, FIRST_RUN_MS).unref();
  setInterval(tick, EVERY_MS).unref();
}
