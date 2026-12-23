/**
 * A frame's own pictures, video and audio, by name (`/_f/<token>/<path>`, `/r/_f/...` for outsiders).
 * - The frame's token opens it only once the frame has been served, through a grant bound to the same
 * version, audience and origin. An unknown or expired one, another origin's, and an audience that may no
 * longer read the page are the same 404, decided again on every request.
 * - A script, a stylesheet, a font, captions and any other kind have no address.
 * - It is never a page: a request for a document or a frame is refused, and the bytes carry a sandbox
 * policy and `nosniff`.
 * - It never redirects: after a redirect a browser checks only the policy's origin, not its path.
 * Every picture, video and audio file the version keeps can be asked for by path by whoever is shown the
 * page, whether the page shows it or not. A save tells its author which of them the page names nowhere
 * (write.ts `byPath`).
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
 * `segments` are already decoded. One that holds a slash of its own (`%2F`) or a null byte is refused,
 * never joined.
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
