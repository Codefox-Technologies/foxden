import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Where a recording file lives, from the stem the app asks for — or null when
 * the stem is not one we could have minted. The stem is a bare `${botId}`
 * (legacy single recording), `${botId}-${recordingId}` (one segment of a
 * multi-recording call), or the same stem naming a full-call audio capture
 * (ARC-165): letters, digits, `_` and `-` only, no separators, no traversal. A
 * trailing `.mp4` or `.flac` is tolerated because the GET route always has.
 *
 * A stem may exist as either container: the `.mp4` a screen-recording segment
 * wrote, or the `.flac` the full-audio capture wrote. Whichever is on disk
 * wins; with neither, `.mp4` answers: the historical shape, so an absent
 * file's GET still 404s and a DELETE still reports absent through the path it
 * always did. The two can never collide: recording ids are fresh 8-hex draws,
 * and one capture writes exactly one file.
 */
export function recordingPath(dir: string, stem: string): string | null {
  const name = stem.replace(/\.(mp4|flac)$/, "");
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) return null;
  for (const ext of [".mp4", ".flac"]) {
    try {
      statSync(join(dir, name + ext));
      return join(dir, name + ext);
    } catch {
      /* not this container */
    }
  }
  return join(dir, name + ".mp4");
}

/** The content type a recording file answers as, by its container. */
export function recordingContentType(path: string): string {
  return path.endsWith(".flac") ? "audio/flac" : "video/mp4";
}

/**
 * Delete one recording for good, when its meeting is deleted. "absent" is a
 * success, not an error: a retried delete, or a meeting whose file was never
 * written, must not block the meeting's own deletion.
 */
export function removeRecording(path: string): "removed" | "absent" {
  try {
    statSync(path);
  } catch {
    return "absent";
  }
  rmSync(path, { force: true });
  return "removed";
}

/**
 * Every recording on this volume, as the stems `recordingPath` accepts plus
 * their age. The app's orphan sweep reads this to find videos (and full-call
 * audio files) whose meeting no longer exists. A missing directory is an empty
 * list, not an error: an instance that never recorded has never created it.
 */
export function listRecordings(dir: string): { stem: string; mtimeMs: number }[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: { stem: string; mtimeMs: number }[] = [];
  for (const name of names) {
    if (!name.endsWith(".mp4") && !name.endsWith(".flac")) continue;
    const stem = name.slice(0, name.lastIndexOf("."));
    if (!recordingPath(dir, stem)) continue;
    try {
      out.push({ stem, mtimeMs: statSync(join(dir, name)).mtimeMs });
    } catch {
      /* removed between readdir and stat */
    }
  }
  return out;
}
