/**
 * A version of an interactive page handed back whole (design §10): its folder as a zip, `index.html` and every file
 * the version holds, each at its path, so what was saved can be fetched again and worked on.
 *
 * The rules are a file page's (lib/files/read.ts). Who may: whoever reads the page, decided here on every request
 * through the page's own read right; a page that does not exist, one in another organisation, one in the trash and
 * one the viewer cannot read all come back the same, null. An agent is never handed a version that may hold a
 * credential (`heldFromAgents`): the callers that serve an agent refuse it, as they do a file
 * (lib/files/transfer.ts, lib/mcp/tools.ts). The zip is sent as a download, never shown. A room's visitor is never
 * offered it: nothing under `/r/` reads this.
 */
import { Readable } from "node:stream";
import type { DbOrTx } from "@/lib/db/client";
import { disposition } from "@/lib/files/serve";
import type { BlobStore } from "@/lib/files/store";
import { getPage } from "@/lib/pages/queries";
import type { Viewer } from "@/lib/spaces/access";
import { EXTRACT_MAX_BYTES } from "@/lib/files/extract";
import { cleanAssetPath, scansAsText } from "./parse";
import { artifactVersion, sniffedTypes, type ArtifactVersion } from "./read";
import { packArtifact } from "./zip";

export interface ArtifactFolder {
  version: ArtifactVersion;
  /** What the download is called. */
  fileName: string;
  /**
   * Files no scan for a credential has read, and that may hold text (§16.4). A save scans the files a page uses that
   * are text by their kind (a stylesheet, a script, captions, an SVG) and every file a page cannot use, up to the
   * size a scan reads, and takes the rest to be pictures, films, sound and fonts, which have no text to read. These
   * are the ones too large to have been read, and the ones whose bytes are not what their name says: each file's type
   * was told from its bytes when it was stored (lib/files/blobs.ts).
   */
  unread: string[];
}

/** What stored bytes are when they hold no text to scan: a picture (an SVG is text), a film, sound, a font, or bytes of no known kind. */
const NO_TEXT = /^(image\/(?!svg\+xml)|video\/|audio\/|font\/|application\/(octet-stream|ogg)$)/;

/** Whether an agent is refused this folder: its version is flagged for a credential, or holds a file no scan has read. */
export const heldFromAgents = (folder: ArtifactFolder) => folder.version.credentialFlagged || folder.unread.length > 0;

/** One version of a readable, live interactive page, as its folder; null for anything else. */
export async function readableArtifactFolder(db: DbOrTx, viewer: Viewer, pageId: string, number: number): Promise<ArtifactFolder | null> {
  const page = await getPage(db, viewer, pageId);
  if (!page || page.trashedAt || page.kind !== "artifact") return null;
  const version = await artifactVersion(db, { organisationId: viewer.organisationId, pageId }, number);
  if (!version) return null;
  const sniffed = await sniffedTypes(db, version.assets.filter((a) => !scansAsText(a.category, a.contentType)).map((a) => a.hash));
  const unread = version.assets.filter((a) => (scansAsText(a.category, a.contentType) ? a.size > EXTRACT_MAX_BYTES : !NO_TEXT.test(sniffed.get(a.hash) ?? "")));
  // A title is anything a person typed; a file's name holds no path and no control character.
  const stem = page.title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim() || "Interactive page";
  return { version, fileName: `${stem} v${version.number}.zip`, unread: unread.map((a) => a.path) };
}

/** The bytes a folder holds, before they are zipped. */
export const folderBytes = (v: ArtifactVersion) => v.entrySize + v.assets.reduce((n, a) => n + a.size, 0);

/** The folder's zip, read from the store as it is written. */
export function folderZip(store: BlobStore, v: ArtifactVersion): Readable {
  const from = (hash: string) =>
    async function* (): AsyncIterable<Uint8Array> {
      yield* await store.read(hash);
    };
  // A save cleans every path. One written another way (an archive restored by hand) is left out if it would stand in
  // for the page itself or climb out of the folder where the zip is opened.
  const assets = v.assets.filter((a) => a.path !== "index.html" && cleanAssetPath(a.path) === a.path);
  return packArtifact([{ path: "index.html", bytes: from(v.entryHash) }, ...assets.map((a) => ({ path: a.path, bytes: from(a.hash) }))]);
}

/** The folder as a download. */
export function serveFolder(store: BlobStore, folder: ArtifactFolder): Response {
  return new Response(Readable.toWeb(folderZip(store, folder.version)) as ReadableStream<Uint8Array>, {
    status: 200,
    headers: {
      "content-type": "application/zip",
      "content-disposition": disposition("attachment", folder.fileName),
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
}
