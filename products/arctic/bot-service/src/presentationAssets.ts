import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { BEAT_CORS_HEADERS } from "./beatAssets.js";

/**
 * The TEMPORARY asset lane: one clip, uploaded by the app for one live bot,
 * held for minutes, served once to that bot's meeting page, then forgotten.
 *
 * This is the runtime twin of beatAssets.ts and exists for the same mechanical
 * reason: meet.google.com is service-worker-controlled, so an asset the meeting
 * page can actually load has to be served CROSS-ORIGIN by a real server, with
 * CORS, or the <video> either fails or taints the captured canvas. Read that
 * file first — every word of its CORS reasoning applies here unchanged.
 *
 * Three things make this lane different from the shipped one, and each is a
 * deliberate narrowing rather than an extension:
 *
 *   - **It is memory, not a directory.** The bytes never touch disk. There is
 *     no traversal surface, no orphan file to sweep after a crash, and — the
 *     operational point — no shared volume between replicas, which is a
 *     tradeoff that has to be chosen explicitly rather than acquired by
 *     accident. A replica that restarts simply has nothing, and the app
 *     re-uploads; the page that would have played it is gone too.
 *   - **It is bot-scoped.** An asset is put for one botId and can only ever be
 *     resolved with that same botId. One meeting's artifact is not reachable
 *     through another meeting's controls even on the same box.
 *   - **It expires.** These are a client's branded frames, not the brand's own
 *     art. They are held for as long as a presentation plausibly needs and not
 *     one minute longer, and a finished bot's copy is dropped immediately.
 *
 * The serving URL itself is UNAUTHENTICATED, and that is forced rather than
 * chosen: the consumer is a `<video crossorigin="anonymous">` inside a Meet
 * page, which cannot carry the fleet secret and must not (a credentialed
 * cross-origin load is exactly what the wildcard ACAO forecloses). What stands
 * in for auth is an unguessable 128-bit name plus a short TTL — a capability
 * URL. It is worth being explicit that this is the security property: anyone
 * holding the name holds the clip until it expires. Nothing derives the name
 * from the meeting, the bot, or the tenant, the name is never logged, and the
 * bytes are gone minutes later.
 */

/** The one path these assets are served under — namespaced away from the API. */
export const PRESENT_URL_PREFIX = "/__cfx-present/";

/**
 * The only name shape that is served: 32 hex characters and `.webm`. Not a
 * pattern the caller can influence — the store MINTS these — so the regex is
 * belt to the store's braces, and forecloses traversal structurally the way
 * BEAT_ASSET_NAME does rather than by checking a resolved path afterwards.
 */
export const PRESENT_ASSET_NAME = /^[a-f0-9]{32}\.webm$/;

/**
 * The size cap, and it is a product decision as much as a memory one: the tile
 * is 1280×720 for four to six seconds, which the shipped library encodes in
 * well under this (its heaviest clip is 1.6 MB). Anything materially bigger is
 * not the thing this lane is for.
 */
export const PRESENT_MAX_BYTES = 4 * 1024 * 1024;

/**
 * How long an uploaded clip stays available.
 *
 * Long enough that an operator can upload, look at the preview, decide, and
 * present — the whole point of the two-step flow is that a human thinks in
 * between. Short enough that a meeting's client-branded bytes are not sitting
 * in a long-running process an hour later. A presentation that misses this
 * window is re-uploaded, which costs one request.
 */
export const PRESENT_TTL_MS = 15 * 60 * 1000;

/** How many clips one box holds at once before the oldest is evicted. */
export const PRESENT_MAX_ASSETS = 8;

/**
 * The shipped card every presentation begins and ends on.
 *
 * A constant, not a setting, and pinned here rather than accepted from the
 * caller: brand canon says a generated frame is never a resting state
 * (packages/brand DESIGN.md, the motion-illustration ruling), and the cheapest
 * way to keep that true is for the question never to be askable over HTTP. It
 * is the same `assets/tile/arctic-card.png` the idle tile crossfades with, so a
 * presentation hands back to the ordinary tile invisibly — see
 * assets/README.md on why that card and the live draw share one set of numbers.
 */
export const PRESENT_END_CARD = "arctic-card.png";

/**
 * Is this a WebM at all?
 *
 * The EBML magic, checked on the way IN. This is not a codec check and cannot
 * be one — the container says nothing about whether the video inside is VP9 or
 * H.264, and only the app (which has ffprobe and owns the artifact) can prove
 * that. It is the cheap structural gate that stops the one mistake with a
 * documented history here: an MP4 reaching the tile, which the bot's Chromium
 * cannot decode at all, failing every beat closed behind a perfect idle card
 * with nothing in any log. See assets/README.md.
 */
export function isWebm(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  );
}

/** The absolute URL the meeting page will be handed. Throws on a bad origin. */
export function presentAssetUrl(origin: string, name: string): string {
  const url = new URL(PRESENT_URL_PREFIX + name, origin);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`presentation asset origin must be http(s): ${origin}`);
  }
  return url.href;
}

interface StoredAsset {
  botId: string;
  bytes: Buffer;
  expiresAt: number;
  storedAt: number;
}

export interface PresentationStoreOptions {
  /** Injectable clock, for tests. */
  now?: () => number;
  ttlMs?: number;
  maxAssets?: number;
  maxBytes?: number;
}

export class PresentationStore {
  private readonly assets = new Map<string, StoredAsset>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly maxAssets: number;
  private readonly maxBytes: number;

  constructor(opts: PresentationStoreOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.ttlMs = opts.ttlMs ?? PRESENT_TTL_MS;
    this.maxAssets = opts.maxAssets ?? PRESENT_MAX_ASSETS;
    this.maxBytes = opts.maxBytes ?? PRESENT_MAX_BYTES;
  }

  /**
   * Take a clip for one bot and mint its name, or refuse it. Refusal is null
   * rather than a throw: every caller's answer to "we won't hold this" is the
   * same 4xx, and a rejected upload is not exceptional.
   */
  put(botId: string, bytes: Buffer): string | null {
    if (!botId || bytes.length === 0 || bytes.length > this.maxBytes) return null;
    if (!isWebm(bytes)) return null;
    this.sweep();
    // Evict the OLDEST, not a random one: the newest upload is the one an
    // operator is about to look at.
    while (this.assets.size >= this.maxAssets) {
      let oldestName: string | null = null;
      let oldestAt = Number.POSITIVE_INFINITY;
      for (const [name, asset] of this.assets) {
        if (asset.storedAt < oldestAt) {
          oldestAt = asset.storedAt;
          oldestName = name;
        }
      }
      if (!oldestName) break;
      this.assets.delete(oldestName);
    }
    const at = this.now();
    const name = `${randomBytes(16).toString("hex")}.webm`;
    this.assets.set(name, { botId, bytes, storedAt: at, expiresAt: at + this.ttlMs });
    return name;
  }

  /**
   * The bytes behind a name, for a caller that proves which bot it is asking
   * as. `botId` is not decoration — it is the whole tenancy boundary on this
   * box, so it has no default and there is no unscoped read.
   */
  get(name: string, botId: string): StoredAsset | null {
    this.sweep();
    const asset = this.assets.get(name);
    if (!asset || asset.botId !== botId) return null;
    return asset;
  }

  /**
   * The bytes for the SERVING route, which has no bot identity to offer — the
   * requester is a <video> in a meeting page and the unguessable name is the
   * capability. Deliberately a separate method from `get` so that every
   * unscoped read is spelled differently from every scoped one, and shows up
   * as such at its call site.
   */
  getByName(name: string): StoredAsset | null {
    this.sweep();
    return this.assets.get(name) ?? null;
  }

  /** Forget everything held for a bot — its meeting is over. */
  dropBot(botId: string): void {
    for (const [name, asset] of this.assets) {
      if (asset.botId === botId) this.assets.delete(name);
    }
  }

  size(): number {
    this.sweep();
    return this.assets.size;
  }

  /** Drop what has aged out. Cheap: the map holds single digits of entries. */
  private sweep(): void {
    const at = this.now();
    for (const [name, asset] of this.assets) {
      if (asset.expiresAt <= at) this.assets.delete(name);
    }
  }
}

/**
 * Register `GET/HEAD/OPTIONS /__cfx-present/:name`.
 *
 * Total, like the beat lane it mirrors: every path answers exactly once and
 * nothing throws out of a handler. Registered only when the presentation
 * primitive is enabled, so a default box serves no such route at all.
 */
export function registerPresentationAssetRoutes(
  app: FastifyInstance,
  store: PresentationStore,
): void {
  // `no-store`, where the shipped clips are `no-cache`. Those are immutable
  // brand art worth revalidating; this is one meeting's client-branded bytes
  // with a TTL, and a copy of it in Chromium's persistent profile volume would
  // outlive the asset it is a copy of.
  const headers = { ...BEAT_CORS_HEADERS, "cache-control": "no-store" };
  app.route({
    method: ["GET", "HEAD"],
    url: `${PRESENT_URL_PREFIX}:name`,
    handler: async (req, reply) => {
      const name = (req.params as { name?: string }).name ?? "";
      const asset = PRESENT_ASSET_NAME.test(name) ? store.getByName(name) : null;
      if (!asset) {
        return reply.code(404).headers(headers).type("text/plain").send("no such presentation");
      }
      return reply.code(200).headers(headers).type("video/webm").send(asset.bytes);
    },
  });
  app.options(`${PRESENT_URL_PREFIX}:name`, async (_req, reply) =>
    reply
      .code(204)
      .headers({
        ...headers,
        "access-control-allow-methods": "GET, HEAD, OPTIONS",
        "access-control-allow-private-network": "true",
        "access-control-max-age": "600",
      })
      .send(),
  );
}
