/**
 * An artifact upload's bytes (design §10): one HTML file, or a zip holding an `index.html` and the files it
 * uses. A zip is read entry by entry, each inflated as a stream and counted as it arrives, so a zip that
 * claims little and inflates to a lot is stopped at the limit rather than held in memory. Paths are only
 * names here (nothing is written to disk), and one that climbs out of the root is refused.
 */
import { PassThrough, pipeline, Readable } from "node:stream";
import JSZip from "jszip";
import { assetType, cleanAssetPath, isTextAsset } from "./parse";

export interface ArtifactFile {
  path: string;
  bytes: Buffer;
}

export interface Unpacked {
  html: string;
  files: ArtifactFile[];
  /** The upload was a zip: its files are the whole folder, and a save keeps every one of them (write.ts). */
  whole: boolean;
}

export type UnpackRefusal = { ok: false; reason: "invalid-artifact" | "too-large"; message: string };

const isZip = (b: Buffer) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
/** What a desktop or a checkout leaves in a folder that is no part of it. */
const IGNORED = (p: string) => p.startsWith("__MACOSX/") || /(^|\/)\.DS_Store$/.test(p) || /(^|\/)Thumbs\.db$/i.test(p) || /(^|\/)\.git\//.test(p);

/** What an upload holds: its HTML and its other files, within the artifact's limits. */
export async function unpackArtifact(bytes: Buffer, limits: { maxBytes: number; maxFiles: number }): Promise<Unpacked | UnpackRefusal> {
  if (!isZip(bytes)) {
    const html = bytes.toString("utf8");
    if (!html.trim()) return { ok: false, reason: "invalid-artifact", message: "The upload is empty." };
    return { html, files: [], whole: false };
  }
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  } catch {
    return { ok: false, reason: "invalid-artifact", message: "That zip could not be read." };
  }
  const entries = Object.values(zip.files).filter((f) => !f.dir && !IGNORED(f.name));
  if (entries.length > limits.maxFiles) return { ok: false, reason: "too-large", message: `An interactive page holds at most ${limits.maxFiles} files; this zip has ${entries.length}.` };

  // A zip made by zipping a folder has every file under that folder: its root is the folder.
  const names = entries.map((e) => e.name);
  const top = names[0]?.split("/")[0];
  const prefix = top && names.every((n) => n.startsWith(`${top}/`)) && names.includes(`${top}/index.html`) ? `${top}/` : "";
  if (!names.includes(`${prefix}index.html`)) return { ok: false, reason: "invalid-artifact", message: "A zip needs an index.html at its top, beside the files it uses." };

  let total = 0;
  let html = "";
  const files: ArtifactFile[] = [];
  for (const entry of entries) {
    // JSZip tidies a name that climbs out ("../x" becomes "x"); such a zip is refused, not quietly rearranged.
    const original = (entry as { unsafeOriginalName?: string }).unsafeOriginalName ?? entry.name;
    const path = original === entry.name ? cleanAssetPath(entry.name.slice(prefix.length)) : null;
    if (!path) return { ok: false, reason: "invalid-artifact", message: `The zip holds a file with a path an interactive page cannot use: ${original.slice(0, 200)}` };
    const chunks: Buffer[] = [];
    try {
      await new Promise<void>((resolve, reject) => {
        const stream = entry.nodeStream("nodebuffer");
        stream.on("data", (c: Buffer) => {
          total += c.length;
          if (total > limits.maxBytes) {
            (stream as unknown as { destroy?: () => void }).destroy?.();
            reject(new RangeError("too large"));
          } else chunks.push(c);
        });
        stream.on("end", () => resolve());
        stream.on("error", reject);
      });
    } catch (e) {
      if (e instanceof RangeError) return { ok: false, reason: "too-large", message: `An interactive page's files together hold at most ${Math.floor(limits.maxBytes / (1024 * 1024))} MB.` };
      return { ok: false, reason: "invalid-artifact", message: "That zip could not be read." };
    }
    const data = Buffer.concat(chunks);
    if (path === "index.html") html = data.toString("utf8");
    else files.push({ path, bytes: data });
  }
  if (!html.trim()) return { ok: false, reason: "invalid-artifact", message: "The zip's index.html is empty." };
  return { html, files, whole: true };
}

/** One file of a folder on its way out: its path from the root, and its bytes, read only when the zip reaches it. */
export interface FolderFile {
  path: string;
  bytes: () => AsyncIterable<Uint8Array>;
}

/** Whether a file is worth deflating: all but the pictures, films, sound and fonts, which are compressed already. */
const compresses = (path: string) => {
  if (path === "index.html") return true;
  const type = assetType(path);
  return !type || isTextAsset(type.category, type.contentType);
};

/**
 * A folder as a zip, the way out of what `unpackArtifact` takes in: every file at its path. It is written as a
 * stream, one file open at a time and only as far ahead as its reader has read, so a folder at the limit is never
 * held in memory. A picture, a film, sound or a font is compressed already and is only stored, which costs the
 * server nothing; everything else is deflated. Sizes are written after each file's bytes, as a stream must, and in the directory at the
 * end, where every common tool reads them. A file that cannot be read fails the zip, and a reader that gives up
 * part-way closes whatever file was open.
 */
export function packArtifact(files: readonly FolderFile[]): Readable {
  const zip = new JSZip();
  const out = new PassThrough();
  // A generator's body runs at its first read, so a file is opened only when the zip reaches it.
  const sources = files.map((f) =>
    Readable.from(
      (async function* () {
        for await (const chunk of f.bytes()) yield Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      })(),
    ),
  );
  files.forEach((f, i) => zip.file(f.path, sources[i]!, { compression: compresses(f.path) ? "DEFLATE" : "STORE" }));
  // JSZip keeps a file's failure to itself while its reader is slow, and the zip would then wait for ever: the
  // failure is handed to the reader here.
  for (const s of sources) s.once("error", (e) => out.destroy(e));
  // Read to its end, failed, or left early: any file still open is closed.
  return pipeline(zip.generateNodeStream({ streamFiles: true }), out, () => sources.forEach((s) => s.destroy()));
}

