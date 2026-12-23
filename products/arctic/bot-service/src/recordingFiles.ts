import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Null for any stem we could not have minted: letters, digits, `_` and `-` only, so no separators and no
 * traversal. A trailing `.mp4` or `.flac` is tolerated. Whichever file is on disk wins; with neither, `.mp4`
 * answers, so a GET still 404s and a DELETE still reports absent.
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

export function recordingContentType(path: string): string {
  return path.endsWith(".flac") ? "audio/flac" : "video/mp4";
}

/** "absent" is a success: a retried delete, or a file never written, must not block the meeting's own deletion. */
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
 * Stems and ages for the app's orphan sweep. A missing directory is an empty list: an instance that never
 * recorded has none.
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
