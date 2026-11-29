/**
 * An artifact's frame (`/_f/<token>/index.html`, and `/r/_f/<token>/index.html` for outsiders; design §10).
 * It reads no session: the token is the whole of what the request may have.
 *
 * - Only a frame asks for it: a request without `Sec-Fetch-Dest: iframe` (a person opening the link in a
 *   tab, a script fetching it) is answered 404, as is a token unknown, spent, expired or of the other
 *   origin, and one whose audience may no longer read the page.
 * - The page is the stored version (or an editor's draft) rewritten for the sandbox (inline.ts), with a
 *   media token of its own for what it streams, under the frame's headers (csp.ts): `frameResponse`, the
 *   half that asks nothing of the database, which the preview serves a folder with too
 *   (scripts/page-preview/server.ts).
 */
import { randomBytes } from "node:crypto";
import { artifactOrigins, artifactSettings } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import type { FrameBase, FrameMode } from "@/lib/db/schema";
import type { BlobStore } from "@/lib/files/store";
import { baseOrigin, frameFolder, frameHeaders, mediaPath, type FrameOrigins } from "./csp";
import { audienceMayRead, mintFolderGrant, mintMediaToken, useFrameToken } from "./frame-token";
import { renderFrame, type ServedAsset } from "./inline";
import { artifactVersion, readBytes, readText } from "./read";
import { runtimeScript } from "./runtime";

/** What every refusal is: nothing that tells a missing token from a spent or a forbidden one. */
export const frameNotFound = () =>
  new Response("Not found", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox" },
  });

export interface FrameSource {
  html: string;
  assets: ReadonlyMap<string, ServedAsset>;
  read: (hash: string) => Promise<Buffer>;
  /** Where a streamed asset is served for this frame. */
  mediaUrl: (hash: string) => string;
  inlineMaxBytes: number;
  mode: FrameMode;
  /** The frame's own folder (csp.ts `frameFolder`), where it is served from one and its files answer there by name. */
  folder?: string | null;
}

/** The frame's answer: the page rewritten for the sandbox, with the runtime and this answer's nonce, under its headers. */
export async function frameResponse(source: FrameSource, origins: FrameOrigins, base: FrameBase): Promise<Response> {
  const scripts = source.mode === "scripts";
  const nonce = scripts ? randomBytes(16).toString("base64url") : null;
  const { folder = null, ...page } = source;
  const body = await renderFrame({ ...page, runtime: scripts ? runtimeScript(baseOrigin(origins, base)) : null, nonce });
  return new Response(body, { status: 200, headers: frameHeaders(origins, base, source.mode, nonce, folder) });
}

/**
 * `inFolder`: the frame was asked for as its folder's `index.html`, so its own pictures, video and audio answer by
 * name beside it (folder.ts). The older address, the token alone, is served as it always was.
 */
export async function serveFrame(db: Db, store: BlobStore, token: string, base: FrameBase, request: Request, now = new Date(), inFolder = false): Promise<Response> {
  if (request.headers.get("sec-fetch-dest") !== "iframe") return frameNotFound();
  const grant = await useFrameToken(db, token, base, now);
  if (!grant || !(await audienceMayRead(db, grant, { checkFeed: true }))) return frameNotFound();
  const version = grant.versionId ? await artifactVersion(db, grant, { id: grant.versionId }) : null;
  if (grant.versionId && !version) return frameNotFound();
  const mode = version?.sandboxFlag && !grant.draftHtml ? "static" : grant.mode;
  const html = grant.draftHtml ?? (await readText(store, version!.entryHash));
  const settings = artifactSettings();
  const mediaToken = version ? await mintMediaToken(db, grant, settings.mediaTtlMs, now) : null;
  const origins = artifactOrigins();
  if (inFolder && version) await mintFolderGrant(db, grant, token, now);
  return frameResponse(
    {
      html,
      assets: new Map<string, ServedAsset>((version?.assets ?? []).map((a) => [a.path, a])),
      read: (hash) => readBytes(store, hash),
      mediaUrl: (hash) => `${mediaPath(base)}${mediaToken}/${hash}`,
      inlineMaxBytes: settings.inlineMaxBytes,
      mode,
      folder: inFolder && version ? frameFolder(origins, base, token) : null,
    },
    origins,
    base,
  );
}
