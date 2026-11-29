/**
 * An artifact's streamed media (`/_m/<token>/<sha256>`, and `/r/_m/...` for outsiders; design §10): the
 * images over the inline limit, and every video and audio file, which a frame names by hash rather than
 * carrying in its page. The token is the frame's media token (frame-token.ts), so:
 *
 * - only a hash the token's version holds as a picture, video, audio or captions is served (a version
 *   keeps its whole folder, and a file of any other kind has no address, here or by its name in the
 *   frame's own folder, folder.ts); any other hash, an
 *   expired token, another origin's token, or an audience that may no longer read the page is the same 404;
 * - every request is decided again, so a reader who loses access loses the rest of the video at once;
 * - byte ranges are honoured (Safari asks for them before it plays anything), and no cookie is set;
 * - it is never a page: a request for a document or a frame is refused, and the bytes carry a sandbox
 *   policy and `nosniff` in case anything opens them anyway.
 */
import { Readable } from "node:stream";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { artifactAssets, type FrameBase } from "@/lib/db/schema";
import { parseRange } from "@/lib/files/serve";
import { HASH, type BlobStore } from "@/lib/files/store";
import { audienceMayRead, mediaGrant } from "./frame-token";
import { isMedia, keptType } from "./parse";
import { frameNotFound } from "./serve";

/** What may ask for media: an element showing it. Not a document, a frame or a worker. */
const MEDIA_DESTS = new Set(["image", "video", "audio", "track"]);

/** Whether a request is one an element showing media makes (or says nothing of what it is for, as an older browser does). */
export function asksAsMedia(request: Request): boolean {
  const dest = request.headers.get("sec-fetch-dest");
  return dest === null || MEDIA_DESTS.has(dest);
}

export async function serveMedia(db: Db, store: BlobStore, token: string, hash: string, base: FrameBase, request: Request, now = new Date()): Promise<Response> {
  if (!asksAsMedia(request)) return frameNotFound();
  if (!HASH.test(hash)) return frameNotFound();
  const grant = await mediaGrant(db, token, base, now);
  if (!grant?.versionId || !(await audienceMayRead(db, grant, { checkFeed: true }))) return frameNotFound();
  // The same bytes may stand at two paths: one that is media is enough.
  const held = await db
    .select({ path: artifactAssets.path, contentType: artifactAssets.contentType, size: artifactAssets.size })
    .from(artifactAssets)
    .where(and(eq(artifactAssets.organisationId, grant.organisationId), eq(artifactAssets.versionId, grant.versionId), eq(artifactAssets.blobHash, hash)));
  const asset = held.find((a) => isMedia(keptType(a.path).category));
  if (!asset) return frameNotFound();
  return mediaResponse(store, { hash, contentType: asset.contentType, size: asset.size }, request);
}

/**
 * A file's bytes as media: whole or a byte range, never cached where another reader could meet them, never a page,
 * and with no cookie. The half of the media routes that asks nothing of the database (this one, folder.ts, and the
 * preview's, scripts/page-preview/server.ts).
 */
export async function mediaResponse(store: Pick<BlobStore, "read">, asset: { hash: string; contentType: string; size: number }, request: Request): Promise<Response> {
  const { hash } = asset;
  const headers: Record<string, string> = {
    "content-type": asset.contentType,
    "accept-ranges": "bytes",
    etag: `"${hash}"`,
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    // The frame asking is an opaque origin: same-origin would refuse it.
    "cross-origin-resource-policy": "cross-origin",
    "referrer-policy": "no-referrer",
  };
  const range = parseRange(request.headers.get("range"), asset.size);
  if (range === "unsatisfiable") return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${asset.size}` } });
  if (request.method === "HEAD") return new Response(null, { status: 200, headers: { ...headers, "content-length": String(asset.size) } });
  const stream = await store.read(hash, range);
  const body = Readable.toWeb(stream as Readable) as ReadableStream<Uint8Array>;
  if (!range) return new Response(body, { status: 200, headers: { ...headers, "content-length": String(asset.size) } });
  return new Response(body, {
    status: 206,
    headers: { ...headers, "content-length": String(range.end - range.start + 1), "content-range": `bytes ${range.start}-${range.end}/${asset.size}` },
  });
}
