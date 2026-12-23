import { readFile, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { FastifyInstance } from "fastify";

/**
 * The tile's clips and cards, served to the meeting page cross-origin. Not through `context.route`: Meet's
 * page has a service worker, whose own requests Playwright does not intercept, so they reached Google and got
 * a 404. Registering any route also turns Chromium's HTTP cache off for the whole context.
 * The tile is captured into the call, so the media must be CORS-clean: `crossOrigin = "anonymous"` on the
 * element (worker/camera.ts) and `Access-Control-Allow-Origin` here. Without either, the canvas is tainted,
 * captureStream throws and the bot's video dies.
 */

/** The installer builds its URLs from this too. */
const BEAT_URL_PREFIX = "/__cfx-beat/";
/**
 * One path segment, no leading dot, known extensions: checked before the filesystem is touched, so traversal
 * cannot happen.
 */
export const BEAT_ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(mp4|webm|png)$/;
/**
 * Both containers stay: Playwright's Chromium has no H.264, so the library ships WebM, and a build that has it
 * plays .mp4. An extension with no entry here is not served.
 */
export const BEAT_CONTENT_TYPE: Readonly<Record<string, string>> = {
  mp4: "video/mp4",
  webm: "video/webm",
  png: "image/png",
};
export const BEAT_CLIP_EXTS = ["webm", "mp4"] as const;
export const BEAT_CARD_EXT = "png";
export const BEAT_CLIP_EXTS_HUMAN = BEAT_CLIP_EXTS.map((e) => `.${e}`).join("/");
/** Never served: the extension list has no .json. */
export const BEAT_MANIFEST = "beats.json";

/** Not case-folded on purpose: BEAT_ASSET_NAME accepts lower case only, and folding would admit `WALK-IN.MP4`. */
export function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1);
}

export interface BeatAssetDirs {
  beatsDir: string;
  cardsDir: string;
}

/**
 * Built at install time from an origin we are told, so a bad one fails here, where it can be logged. Throws on
 * an unparseable origin; the caller turns beats off.
 */
export function beatAssetUrl(origin: string, name: string): string {
  const url = new URL(BEAT_URL_PREFIX + name, origin);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`beat asset origin must be http(s): ${origin}`);
  }
  return url.href;
}

/** `name` is one already-decoded path segment. Do not decode again: `%252e%252e` would become `..`. */
function resolveBeatAsset(
  name: string,
  dirs: BeatAssetDirs
): { file: string; contentType: string } | null {
  const ext = extOf(name);
  const contentType = BEAT_CONTENT_TYPE[ext];
  if (!BEAT_ASSET_NAME.test(name) || !contentType) return null;
  const dir = ext === BEAT_CARD_EXT ? dirs.cardsDir : dirs.beatsDir;
  const file = join(dir, name);
  // Cannot fail today; it is here so a later edit to the regex cannot open a traversal.
  if (!resolve(file).startsWith(resolve(dir) + sep)) return null;
  return { file, contentType };
}

/**
 * `*`, not a reflected Origin: these files are public, and a wildcard rules out credentialed use. It keeps the
 * canvas untainted. CORP is for the day Meet turns on COEP, when a subresource without it would be blocked.
 */
export const BEAT_CORS_HEADERS: Readonly<Record<string, string>> = {
  "access-control-allow-origin": "*",
  "cross-origin-resource-policy": "cross-origin",
  // No Range support: the clips are short and played from the start.
  "accept-ranges": "none",
  // `no-cache`: keep the bytes but revalidate against the ETag. A long max-age would outlive a redeploy, because
  // the names are not content-hashed and the bot's Chromium profile is a persistent volume. `no-store` downloads
  // the clip again for every beat.
  "cache-control": "no-cache",
};

/**
 * Size and mtime: only a rebuild replaces these files. Strong (no `W/`), which is what lets Chromium reuse a
 * stored media response.
 */
function beatAssetEtag(size: number, mtimeMs: number): string {
  return `"${size.toString(16)}-${Math.round(mtimeMs).toString(16)}"`;
}

/**
 * Unauthenticated: these are brand files from the public image, and the name check confines it to two
 * directories. Never throws; anything unrecognised is a 404. HEAD is explicit because the installer's probe
 * uses it.
 */
export function registerBeatAssetRoutes(app: FastifyInstance, dirs: BeatAssetDirs): void {
  app.route({
    method: ["GET", "HEAD"],
    url: `${BEAT_URL_PREFIX}:name`,
    handler: async (req, reply) => {
      const name = (req.params as { name?: string }).name ?? "";
      const miss = (): unknown =>
        reply.code(404).headers(BEAT_CORS_HEADERS).type("text/plain").send("no such beat asset");
      const hit = resolveBeatAsset(name, dirs);
      if (!hit) return miss();
      try {
        // stat before read, so a revalidation is answered without the body.
        const st = await stat(hit.file);
        const etag = beatAssetEtag(st.size, st.mtimeMs);
        const headers = { ...BEAT_CORS_HEADERS, etag };
        // Exact match only: anything else gets the body, which is slower but never stale.
        if (req.headers["if-none-match"] === etag) return reply.code(304).headers(headers).send();
        const body = await readFile(hit.file);
        return reply.code(200).headers(headers).type(hit.contentType).send(body);
      } catch {
        // A 404 fails the beat closed in the page; an exception does not.
        return miss();
      }
    },
  });
  // Chromium sends a private network preflight when a public page reaches a loopback address. Newer Chrome asks
  // for a permission instead, granted at launch (profile.ts); this stays for a browser that still asks.
  app.options(`${BEAT_URL_PREFIX}:name`, async (_req, reply) =>
    reply
      .code(204)
      .headers({
        ...BEAT_CORS_HEADERS,
        "access-control-allow-methods": "GET, HEAD, OPTIONS",
        "access-control-allow-private-network": "true",
        "access-control-max-age": "600",
      })
      .send()
  );
}
