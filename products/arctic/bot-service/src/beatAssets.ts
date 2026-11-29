import { readFile, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { FastifyInstance } from "fastify";

/**
 * The camera tile's motion assets — the beat CLIPS and the end CARDS the tile
 * rests on — served over HTTP by this service, and loaded by the meeting page
 * CROSS-ORIGIN.
 *
 * Cross-origin on purpose, and this is the whole point of the module:
 * meet.google.com is a SERVICE-WORKER-CONTROLLED page. The previous design —
 * the assets served on the meeting page's own origin through `context.route` —
 * never worked in a real call: Meet's worker claimed `/__cfx-beat/<clip>`,
 * re-issued it to the network, got Google's 404, and handed the <video> a
 * non-video body. `MEDIA_ELEMENT_ERROR: Format error` → the engine's
 * fail-closed → beats silently off for the rest of the meeting, behind a
 * perfectly-rendered idle tile. Every rig that tested on a page WITHOUT a
 * service worker passed while production was dead.
 *
 * What fixes it is NOT that a worker can't see a cross-origin request — it can;
 * a worker's fetch handler sees everything its clients ask for, whatever the
 * origin. What fixes it is that there is now a REAL SERVER behind the URL. The
 * same-origin path had nothing behind it: `context.route` answers requests made
 * by the PAGE, and a request the worker re-issues is the worker's own, which
 * Playwright does not intercept — so it reached Google and came back 404. This
 * URL is answered by this service either way, and rig/beat-assets-sw.ts pins
 * both shapes in a real browser: a worker that passes everything through
 * (200, `fromServiceWorker=true`, our bytes) and one that ignores cross-origin
 * (200, straight from us).
 *
 * The price is CORS, and the canvas is what makes CORS load-bearing rather than
 * paperwork: the tile is `canvas.captureStream()`d into a live customer
 * meeting, and drawing a NON-CORS-clean video onto a canvas taints it — after
 * which captureStream/toDataURL/getImageData throw SecurityError and the bot's
 * video dies mid-call. CORS-clean media does not taint, which takes BOTH
 * halves: `crossOrigin = "anonymous"` on the element (worker/camera.ts) and
 * `Access-Control-Allow-Origin` on the response (here). Neither half is
 * optional, and neither is decoration — the rig's taint CONTROL drops the
 * attribute against this very server and gets SecurityError on the next
 * toDataURL.
 *
 * Deleting `context.route` is part of the fix, not a tidy-up: registering ANY
 * route turns Chromium's HTTP cache off for the whole context and round-trips
 * every Meet request through Node (measured: an `immutable` asset refetched 3×
 * instead of 1× across 3 navigations, ~1.5–2.7× per-request latency).
 */

/**
 * The one path these assets are served under. Namespaced so it can never
 * collide with the service's own API surface, and kept in one place so the URL
 * the installer builds and the route that answers it cannot drift.
 */
export const BEAT_URL_PREFIX = "/__cfx-beat/";
/**
 * The one name shape that is served: a single path segment, no leading dot (no
 * dotfiles, and `..` can't match), and one of the extensions in
 * BEAT_CONTENT_TYPE. Rejecting before touching the filesystem is what makes
 * traversal structurally impossible rather than merely unlikely. Kept as a
 * literal — this is the traversal guard, and a guard you can read in one line
 * is worth more than one assembled at startup.
 */
export const BEAT_ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(mp4|webm|png)$/;
/**
 * What each extension is served as. Two clip containers, because a decoder set
 * is a property of the BROWSER BUILD and not of the web: the Playwright
 * Chromium this service ships in is compiled without proprietary codecs, so it
 * cannot decode H.264 at all and the library ships VP9-in-WebM. A build that
 * does have H.264 plays .mp4 perfectly well, so both stay supported — a mixed
 * library must not be broken by whichever one happens to ship today.
 *
 * Serving a clip under the wrong type is not cosmetic bookkeeping. Chromium
 * sniffs the container and plays it regardless, which is exactly how a codec
 * mistake survives all the way to a browser that disagrees. The map is also the
 * second gate: an extension with no entry here is not served, so widening the
 * regex alone can never leak an unlabelled file.
 */
export const BEAT_CONTENT_TYPE: Readonly<Record<string, string>> = {
  mp4: "video/mp4",
  webm: "video/webm",
  png: "image/png",
};
/** Clip containers, in the manifest's terms. */
export const BEAT_CLIP_EXTS = ["webm", "mp4"] as const;
/** The end cards are the only stills, and they live in the tile asset dir. */
export const BEAT_CARD_EXT = "png";
/** ".webm/.mp4" — for the manifest's own warnings, so they can't drift. */
export const BEAT_CLIP_EXTS_HUMAN = BEAT_CLIP_EXTS.map((e) => `.${e}`).join("/");
/**
 * The library's declaration, shipped beside the clips. Never served (the
 * extension allowlist has no .json in it); it is our data, not an asset the
 * page asks for.
 */
export const BEAT_MANIFEST = "beats.json";

/**
 * Lowercase-only extension, without the dot. Deliberately NOT case-folded:
 * BEAT_ASSET_NAME spells its extensions in lower case and is checked first, so
 * after that gate this only ever returns a key the map has. Folding here would
 * quietly admit `WALK-IN.MP4`, which the name check means to reject.
 */
export function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1);
}

/** Where the two kinds of asset live. Cards ship in the tile dir, clips under it. */
export interface BeatAssetDirs {
  /** assets/tile/beats — the clips. */
  beatsDir: string;
  /** assets/tile — the participant stack's renders and the endpoint cards. */
  cardsDir: string;
}

/**
 * The absolute URL the page will ask for. Built at INSTALL time from an origin
 * we are told (never one the page guesses — see config.selfOrigin), so a bad
 * origin fails here, in Node, where it can be logged, rather than as a dead
 * <video> inside a live meeting. Throws on an unparseable origin; the caller
 * turns that into "beats off" and says so.
 */
export function beatAssetUrl(origin: string, name: string): string {
  const url = new URL(BEAT_URL_PREFIX + name, origin);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`beat asset origin must be http(s): ${origin}`);
  }
  return url.href;
}

/**
 * Name → the file on disk and the type it is served as, or null for anything
 * unrecognised. `name` is ONE already-decoded path segment: Fastify's router
 * decodes `:name` for us, and a legitimate asset name contains no `%` anyway,
 * so this is safe whether or not the router decoded (both forms fail the regex).
 * Decoding again HERE would be the bug — `%252e%252e` would become `..`.
 */
export function resolveBeatAsset(
  name: string,
  dirs: BeatAssetDirs
): { file: string; contentType: string } | null {
  const ext = extOf(name);
  const contentType = BEAT_CONTENT_TYPE[ext];
  if (!BEAT_ASSET_NAME.test(name) || !contentType) return null;
  const dir = ext === BEAT_CARD_EXT ? dirs.cardsDir : dirs.beatsDir;
  const file = join(dir, name);
  // The name check already forbids separators, so this arm can't fail — it is
  // here so that a future edit to the regex can't silently open a traversal.
  if (!resolve(file).startsWith(resolve(dir) + sep)) return null;
  return { file, contentType };
}

/**
 * The headers that make the response usable from meet.google.com.
 *
 * `*` rather than a reflected Origin: these are the brand's own clips and
 * cards, shipped in the image and served to whichever page the bot happens to
 * be joining — there is nothing here to keep from anyone, and a wildcard also
 * forecloses credentialed use, which is what we want. It is what keeps the
 * canvas UNTAINTED; without it the CORS-anonymous element simply fails to load
 * (it does not fall back to a tainting load), and beats fail closed.
 *
 * CORP is belt-and-braces for the day Meet turns on COEP: a cross-origin
 * subresource without it would then be blocked, which — like every failure in
 * this path — would show up as a perfect idle tile and nothing else.
 */
export const BEAT_CORS_HEADERS: Readonly<Record<string, string>> = {
  "access-control-allow-origin": "*",
  "cross-origin-resource-policy": "cross-origin",
  // Whole-file 200s, no Range support: the clips are short and played from the
  // start, and Chromium is happy to stream a non-seekable response.
  "accept-ranges": "none",
  // CACHEABLE, but never on trust — store it, and ask before reusing it.
  //
  // `no-store` was here while request interception was on and Chromium's HTTP
  // cache was off anyway, so it cost nothing. It costs something now: every
  // sting re-downloaded its clip in full (1.6 MB for the particle morph), and
  // a slow re-fetch is a "morph" that shows a still card. The clips ARE
  // immutable — for a given image, a name is a fixed set of bytes — but their
  // names are not content-hashed and the bot's Chromium profile is a
  // PERSISTENT volume, so a long max-age would let a cached clip outlive a
  // redeploy and play yesterday's artwork.
  //
  // `no-cache` is the directive that gets both: the browser may keep the bytes
  // but must revalidate, which against the ETag below is a conditional GET
  // answered 304 with no body — free over loopback, in the same process. A
  // redeploy changes the file and therefore the ETag, so the stale copy can
  // never be served. `beatAssetEtag` is what the tag is made of.
  "cache-control": "no-cache",
};

/**
 * The validator behind `no-cache`: size + mtime, which is what these files'
 * IDENTITY is. They ship inside the image and nothing writes them at runtime,
 * so the only thing that ever replaces one is a rebuild — which changes both.
 * Hashing 1.6 MB on every request to say the same thing would be the more
 * expensive way to be no more correct.
 *
 * Deliberately STRONG (no `W/`): the bytes are identical, not merely
 * equivalent, and a strong validator is what lets Chromium reuse a stored
 * media response instead of re-fetching it.
 */
export function beatAssetEtag(size: number, mtimeMs: number): string {
  return `"${size.toString(16)}-${Math.round(mtimeMs).toString(16)}"`;
}

/**
 * Register `GET/HEAD /__cfx-beat/:name` on the service.
 *
 * Deliberately total, like the route handler it replaces: every path through
 * here answers exactly once (404 for anything unrecognised, unreadable or
 * malformed) and never throws. Unauthenticated, for the same reason /health is:
 * the entire contents are four brand clips and two cards that ship in the
 * public image. The basename allowlist + extension map confine it to exactly
 * those two directories — this is not a static file server.
 *
 * HEAD is registered explicitly rather than left to Fastify's exposeHeadRoutes
 * default: the installer's reachability probe uses it, so it is part of the
 * contract, not a framework convenience that a config change could remove.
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
        // stat BEFORE read: a revalidation that matches is answered without
        // ever touching the 1.6 MB body, which is the whole point of serving
        // these `no-cache` rather than `no-store`.
        const st = await stat(hit.file);
        const etag = beatAssetEtag(st.size, st.mtimeMs);
        const headers = { ...BEAT_CORS_HEADERS, etag };
        // Exact match only. A malformed or list-valued If-None-Match simply
        // gets the body — the fail-safe direction (slower, never staler).
        if (req.headers["if-none-match"] === etag) return reply.code(304).headers(headers).send();
        const body = await readFile(hit.file);
        return reply.code(200).headers(headers).type(hit.contentType).send(body);
      } catch {
        // Named in the manifest but unreadable now — a 404 is the same answer
        // the page already handles (it fails the beat closed), and an
        // exception out of a handler is not.
        return miss();
      }
    },
  });
  // The CORS preflight. A plain `<video crossorigin>` GET is a simple request
  // and never preflights — but Chromium's Private Network Access sends one
  // (Access-Control-Request-Private-Network) when a PUBLIC page reaches a
  // LOOPBACK address, which is the shape of every request in production, and
  // the rig sees exactly that: one OPTIONS per asset from an https tailnet
  // page. Chrome replaced these preflights with its Local Network Access
  // permission (Chrome 142), which the bot grants at launch (profile.ts); the
  // answer stays for any browser that still asks.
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
