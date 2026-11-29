/**
 * A frame's own files, by name (`/_f/<token>/<path>`, and `/r/_f/...` for outsiders; design §10): the pictures,
 * video and audio of the version the frame shows, at the paths its folder holds them at. A frame is served as its
 * folder's `index.html` (csp.ts `frameSrc`), so an address its page builds for itself resolves here, and the frame's
 * policy lets a picture or a film, and nothing else, come from here.
 *
 * It is a way in for the page's own files, never a way out, and it is held as the media route is (media.ts):
 *
 * - the frame's token opens it only once the frame has been served, through a grant of its own bound to the same
 *   version, audience and origin (frame-token.ts `folderGrant`); an unknown or expired one, another origin's, and an
 *   audience that may no longer read the page are the same 404, and every request is decided again;
 * - only a path the version holds, and only a picture, video or audio: a script, a stylesheet, a font, captions and
 *   a file of any other kind have no address, whatever the folder keeps (a page is written those it names);
 * - it is never a page: a request for a document or a frame is refused, and the bytes carry a sandbox policy and
 *   `nosniff`, so an SVG opened as one runs nothing;
 * - it never redirects (after a redirect a browser checks only where it lands against a policy's origin, not its
 *   path; the one redirect an address here can draw is the router's own, tidying a doubled or trailing slash, and
 *   that lands under the same token), reads no session and sets no cookie.
 *
 * What it opens, said plainly: every picture, video and audio file the version keeps, whether the page shows it or
 * not, since nothing can tell which addresses a script will build. The frame's address is in the page around the
 * frame, so whoever is shown the page (a room's visitor too) can ask for any of them by its path while the grant
 * lasts. A save tells its author which of them the page names nowhere (write.ts `byPath`).
 */
import { and, eq } from "drizzle-orm";
import { artifactSettings } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { artifactAssets, type FrameBase } from "@/lib/db/schema";
import type { BlobStore } from "@/lib/files/store";
import { audienceMayRead, folderGrant, keepFolderOpen } from "./frame-token";
import { asksAsMedia, mediaResponse } from "./media";
import { cleanAssetPath, isFolderMedia, keptType } from "./parse";
import { frameNotFound } from "./serve";

/**
 * The file a path under a frame's token names: a clean path from the folder's root to a picture, video or audio
 * file, or null. `segments` is the path as the router hands it over, a segment at a time, each already decoded. One
 * that holds a slash of its own (`%2F`) or a null byte names no file a folder can hold, so it is refused, not joined
 * or looked for.
 */
export function folderPath(segments: readonly string[]): string | null {
  if (!segments.length || segments.some((s) => s.includes("/") || s.includes("\0"))) return null;
  const asked = segments.join("/");
  const path = cleanAssetPath(asked);
  return path !== null && path === asked && isFolderMedia(keptType(path).category) ? path : null;
}

export async function serveFolderFile(db: Db, store: BlobStore, token: string, segments: readonly string[], base: FrameBase, request: Request, now = new Date()): Promise<Response> {
  if (!asksAsMedia(request)) return frameNotFound();
  const path = folderPath(segments);
  if (!path) return frameNotFound();
  const grant = await folderGrant(db, token, base, now);
  if (!grant?.versionId || !(await audienceMayRead(db, grant, { checkFeed: true }))) return frameNotFound();
  const [asset] = await db
    .select({ hash: artifactAssets.blobHash, contentType: artifactAssets.contentType, size: artifactAssets.size })
    .from(artifactAssets)
    .where(and(eq(artifactAssets.organisationId, grant.organisationId), eq(artifactAssets.versionId, grant.versionId), eq(artifactAssets.path, path)))
    .limit(1);
  if (!asset) return frameNotFound();
  // Only a file that was there, for someone who may have it, keeps the folder open: asking in vain does not.
  await keepFolderOpen(db, token, grant, artifactSettings().mediaTtlMs, now);
  return mediaResponse(store, asset, request);
}
