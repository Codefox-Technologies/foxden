/**
 * An export as a list of files by path, from its zip or its unzipped folder. Nothing is written to disk or
 * run; a path that climbs out is refused, and a link or special file is never followed. A zip is read
 * whole into memory, so a very large export is better given as its folder. A zip at its top is more of the
 * same export (Notion's `…-Part-1.zip`).
 */
import { createReadStream } from "node:fs";
import { lstat, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";

export interface ExportFiles {
  readonly paths: readonly string[];
  has(p: string): boolean;
  read(p: string): Promise<Buffer>;
  /** The bytes as a stream, for the store to hash and keep without holding them. */
  stream(p: string): AsyncIterable<Uint8Array>;
}

const IGNORED = (p: string) => p.startsWith("__MACOSX/") || /(^|\/)\.DS_Store$/.test(p) || /(^|\/)Thumbs\.db$/i.test(p);

/** A path inside an export, tidied, or null when it climbs out of it or names nothing. */
function exportPath(raw: string): string | null {
  const p = path.posix.normalize(raw.replace(/\\/g, "/")).replace(/^\.\//, "");
  if (!p || p === "." || p.startsWith("../") || p === ".." || p.startsWith("/")) return null;
  return p.replace(/\/+$/, "");
}

export function filesFrom(entries: Map<string, () => Promise<Buffer>>): ExportFiles {
  const paths = [...entries.keys()];
  return {
    paths,
    has: (p) => entries.has(p),
    read: async (p) => {
      const get = entries.get(p);
      if (!get) throw new Error(`The export holds no file ${p}.`);
      return get();
    },
    async *stream(p) {
      const get = entries.get(p);
      if (!get) throw new Error(`The export holds no file ${p}.`);
      yield await get();
    },
  };
}

async function zipEntries(bytes: Buffer, into: Map<string, () => Promise<Buffer>>, nested: boolean): Promise<void> {
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    // JSZip tidies a name that climbs out ("../x" becomes "x"); such an entry is refused, not rearranged.
    const original = (entry as { unsafeOriginalName?: string }).unsafeOriginalName ?? entry.name;
    const p = original === entry.name ? exportPath(entry.name) : null;
    if (!p) throw new Error(`The export holds a file whose path leaves it: ${original.slice(0, 200)}`);
    if (IGNORED(p)) continue;
    if (!nested && !p.includes("/") && /\.zip$/i.test(p)) {
      await zipEntries(await entry.async("nodebuffer"), into, true);
      continue;
    }
    into.set(p, () => entry.async("nodebuffer"));
  }
}

async function folderEntries(root: string, dir: string, into: Map<string, string>): Promise<void> {
  const names = (await readdir(path.join(root, dir))).sort();
  for (const name of names) {
    const rel = dir ? `${dir}/${name}` : name;
    if (IGNORED(rel)) continue;
    const info = await lstat(path.join(root, rel));
    if (info.isDirectory()) await folderEntries(root, rel, into);
    else if (info.isFile()) into.set(rel, path.join(root, rel));
  }
}

export async function openExport(location: string): Promise<ExportFiles> {
  const info = await stat(location);
  if (info.isDirectory()) {
    const files = new Map<string, string>();
    await folderEntries(location, "", files);
    return {
      paths: [...files.keys()],
      has: (p) => files.has(p),
      read: (p) => {
        const abs = files.get(p);
        if (!abs) throw new Error(`The export holds no file ${p}.`);
        return readFile(abs);
      },
      stream: (p) => {
        const abs = files.get(p);
        if (!abs) throw new Error(`The export holds no file ${p}.`);
        return createReadStream(abs) as AsyncIterable<Uint8Array>;
      },
    };
  }
  const entries = new Map<string, () => Promise<Buffer>>();
  try {
    await zipEntries(await readFile(location), entries, false);
  } catch (e) {
    throw new Error(`${location} could not be read as a zip: ${e instanceof Error ? e.message : String(e)}`);
  }
  return filesFrom(entries);
}
