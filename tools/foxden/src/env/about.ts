/** What a setting is for: the `#: ` lines above it in the example file its app ships, or what its manifest row says. The
 * docs' settings pages print the same. */
import * as path from "node:path";
import type { Manifest } from "../manifest/schema.ts";
import { stackFile } from "../stack/files.ts";

export function aboutKeys(manifest: Manifest): ReadonlyMap<string, string> {
  const about = new Map<string, string>();
  let notes: string[] = [];
  for (const line of stackFile(manifest.id, path.basename(manifest.envExample)).split("\n")) {
    if (line.startsWith("#:")) {
      notes.push(line.slice(2).trim());
      continue;
    }
    const key = /^(?:#\s*)?([A-Z][A-Z0-9_]*)=/.exec(line)?.[1];
    if (key !== undefined && notes.length > 0) about.set(key, notes.join(" "));
    notes = [];
  }
  for (const row of manifest.env) if (row.kind === "optional" && row.about !== undefined && !about.has(row.key)) about.set(row.key, row.about);
  return about;
}
