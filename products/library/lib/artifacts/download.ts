/**
 * An interactive page's version as a zip of its folder. A page that does not exist, one in another
 * organisation, one in the trash and one the viewer cannot read are all the same null. An agent is never
 * handed a version that may hold a credential (`heldFromAgents`): the callers that serve one refuse it.
 * Always a download, never shown, and never offered to a room's visitor.
 */
import { Readable } from "node:stream";
import { contentDisposition } from "@codefox/shared/files/serve.ts";
import type { DbOrTx } from "@/lib/db/client";
import type { BlobStore } from "@/lib/files/store";
import { getPage } from "@/lib/pages/queries";
import type { Viewer } from "@/lib/spaces/access";
import { EXTRACT_MAX_BYTES } from "@/lib/files/extract";
import { cleanAssetPath, scansAsText } from "./parse";
import { artifactVersion, sniffedTypes, type ArtifactVersion } from "./read";
import { packArtifact } from "./zip";

export interface ArtifactFolder {
  version: ArtifactVersion;
  fileName: string;
  /**
   * Files no credential scan has read and that may hold text: the ones too large to have been read, and the
   * ones whose bytes are not what their name says (lib/files/blobs.ts). Pictures, films, sound and fonts
   * have no text to read.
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

export function serveFolder(store: BlobStore, folder: ArtifactFolder): Response {
  return new Response(Readable.toWeb(folderZip(store, folder.version)) as ReadableStream<Uint8Array>, {
    status: 200,
    headers: {
      "content-type": "application/zip",
      "content-disposition": contentDisposition(folder.fileName),
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
}
