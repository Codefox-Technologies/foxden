/**
 * An export as the Notion and Confluence importers read it (design §18 phase 5): the zip a person
 * downloaded, or the folder they unzipped it into, as a list of files by path. Nothing is written to
 * disk and nothing in it is run. A path that climbs out of the export is refused, and a link or a
 * special file in a folder is never followed.
 *
 * - **A zip** is read whole into memory (JSZip, as an artifact upload is), each entry inflated as it is
 *   needed. A zip inside it at its top (Notion splits a large workspace into `…-Part-1.zip` and so on)
 *   is opened as more of the same export. A very large export is better unzipped first and given as
 *   its folder, which is read file by file.
 * - **Paths** are `/`-separated and relative to the export's top, in the order the export lists them
 *   (a folder's: sorted). The bits every zip tool adds (`__MACOSX/`, `.DS_Store`, `Thumbs.db`) are not
 *   part of it.
 */
import { createReadStream } from "node:fs";
import { lstat, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";

export interface ExportFiles {
  /** Every file in the export, by its path inside it. */
  readonly paths: readonly string[];
  has(p: string): boolean;
  read(p: string): Promise<Buffer>;
  /** The bytes as a stream, for the store to hash and keep without holding them. */
  stream(p: string): AsyncIterable<Uint8Array>;
}

const IGNORED = (p: string) => p.startsWith("__MACOSX/") || /(^|\/)\.DS_Store$/.test(p) || /(^|\/)Thumbs\.db$/i.test(p);

/** A path inside an export, tidied, or null when it climbs out of it or names nothing. */
export function exportPath(raw: string): string | null {
  const p = path.posix.normalize(raw.replace(/\\/g, "/")).replace(/^\.\//, "");
  if (!p || p === "." || p.startsWith("../") || p === ".." || p.startsWith("/")) return null;
  return p.replace(/\/+$/, "");
}

/** Files already in memory (a test's, or a zip's entries): the same shape as an export on disk. */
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

/** The export at `location`: a zip file, or a folder holding what one held. */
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
