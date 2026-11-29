import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BrowserContext, Page } from "playwright";
import {
  BEAT_ASSET_NAME,
  BEAT_CARD_EXT,
  BEAT_CLIP_EXTS,
  BEAT_CLIP_EXTS_HUMAN,
  BEAT_CONTENT_TYPE,
  BEAT_MANIFEST,
  beatAssetUrl,
  extOf,
} from "../beatAssets.js";
import { config } from "../config.js";
import type { CameraPresentation, CameraPresentResult } from "../types.js";
import { BRAND_BYLINE, BRAND_NAME, DEFAULT_BRAND_NAME, handleForBrand } from "../brand.js";

/** The tile dir the image ships with; anything else is operator-supplied art. */
const SHIPPED_TILE_DIR = "/app/assets/tile";

/**
 * Whether to draw the shipped "ARCTIC MEET" wordmark render on the tile.
 *
 * The render spells ARCTIC MEET, so a renamed env install that has NOT supplied
 * its own tile art must not wear it — the name row falls through to canvas text
 * of its own `BRAND_NAME` instead, exactly as the app lockup does when a rename
 * brings no lockup art (lib/brand.ts). A renamed install that pointed
 * `BOT_BRAND_TILE_DIR` at its own renders keeps whatever wordmark it put there.
 * The default Arctic install is unchanged.
 */
export function useShippedWordmark(
  brandName: string,
  tileDir: string | undefined,
): boolean {
  const renamed = brandName.trim() !== DEFAULT_BRAND_NAME;
  const shippedTileDir = !tileDir || tileDir === SHIPPED_TILE_DIR;
  return !(renamed && shippedTileDir);
}

/**
 * Branded virtual camera — the bot's participant tile, rendered in-page.
 *
 * `setupVirtualCamera` is injected via `context.addInitScript` and patches
 * `navigator.mediaDevices.getUserMedia`: video requests get a
 * `canvas.captureStream()` of a card we draw (the participant stack — arctic
 * head over the ARCTIC MEET name over the "by Codefox" byline — plus the live
 * REC status), audio requests pass
 * through untouched. The tile also performs BEATS: a clip that morphs the idle
 * card into an endpoint card and back, on join and on a timer (see
 * `CameraBeat`). Failure semantics are asymmetric on
 * purpose: audio degrades to the ORIGINAL getUserMedia, but a failed video
 * path degrades to NO camera (a NotFoundError rejection, i.e. the avatar
 * tile) — never to the real getUserMedia, which on a box with a physical
 * webcam (local/self-hosted runs) would broadcast the actual camera.
 * No host dependencies (this replaced the v4l2loopback experiment).
 *
 * Like meetSpeaker.readActiveSpeaker, the page function is deliberately
 * SELF-CONTAINED: no imports, no module-scope references. The same function
 * object is (a) serialized into the page by Playwright and (b) called directly
 * in the jsdom unit tests. Keep it that way — a closure reference compiles
 * fine and then throws `X is not defined` inside the real page.
 *
 * Colours inside the page function are therefore documented COPIES of
 * @codefox/brand tokens (packages/brand/tokens/{core,products}.json) — they
 * cannot import lib/brand.ts without breaking serialization. Each hex carries
 * its token source in a comment; never add a colour that has no token.
 */

/**
 * One motion beat: a clip that morphs the idle tile to an endpoint CARD, holds
 * there, and comes back. The clip is connective illustration only — every
 * resting frame the tile shows is a shipped-asset render (DESIGN.md's motion
 * ruling), which is why `endCardUrl` is not optional.
 */
export interface CameraBeat {
  /**
   * The morph clip. Meet uses an absolute URL on the bot-service origin (see
   * beatAssets.ts); Teams uses an inline data URL because its live meeting page
   * blocks loopback HTTP before the request reaches that service.
   */
  clipUrl: string;
  /**
   * Clean morphs only. Interaction takes (the two foxes meet) are nonsense
   * backwards; omitting this returns via the shared designed crossfade.
   */
  reverseClipUrl?: string;
  /** The card the clip lands on — held, and cross-blended over its last frames. */
  endCardUrl: string;
  /** How long the end card is held before the return leg. */
  holdMs: number;
  /** The join beat. Exactly one entry should carry it; stings use the rest. */
  hero?: boolean;
}

/**
 * A PRESENTATION is a clip handed to the page AFTER the meeting has started,
 * played only when something explicitly asks for it by id.
 *
 * Structurally it is a beat and runs on the same engine below — the same phase
 * gate, the same morph → hold → return, the same rule that a resting frame is a
 * shipped card. It differs in exactly three ways, and each is deliberate: it
 * never joins the sting rotation, it never fires on join or on a timer, and its
 * own failure disables only itself.
 *
 * The engine knows NOTHING about what a presentation contains or who asked for
 * it. It is a generic primitive: a URL it was told to fetch and a card it was
 * told to land on. Every question of authority, provenance and content lives on
 * the service side of the CDP boundary (presentation.ts), because the page is
 * the one place in this system that a meeting can talk to.
 *
 * The vocabulary lives in types.ts with the rest of the service's shared shapes;
 * re-exported here because this is the file that implements it.
 */
export type { CameraPresentation, CameraPresentResult };

export interface CameraPageOpts {
  /**
   * The legacy square fox raster (assets/fox.png) as a data: URL — now only the
   * FALLBACK head, for when `headDataUrl` is null or won't decode.
   *
   * It is paid for unconditionally: ~62 KB of base64 in the init script of
   * every navigation, on a path where `headDataUrl` is present and therefore
   * always wins (`drawIdle`: `head || logo`). Kept anyway, and knowingly. The
   * fallback's whole job is to cover the case where the tile dir is missing or
   * unreadable — `BOT_BRAND_IMAGE` still points at fox.png, self-hosted images
   * predate `assets/tile/`, and the one thing this tile may never do is go
   * blank in someone's meeting. 62 KB against a 4.2 MB clip library is not the
   * weight worth shedding; if it ever is, the fix is to inject it only when
   * `headDataUrl` is null, not to drop the fallback.
   */
  logoDataUrl: string | null;
  /**
   * The participant stack, top to bottom, each as a data: URL of one of the
   * ink-tight renders in assets/tile (scripts/render-tile-cards.mjs):
   *   headDataUrl     the arctic fox head — avatar-scale, the dominant element
   *   wordmarkDataUrl the ARCTIC MEET type alone, the participant's name line
   *   bylineDataUrl   the "by Codefox" device, the standing attribution
   * Each degrades on its own (see `drawIdle`); the identity zone is never left
   * blank. The byline is a RENDER, not canvas text, because "Codefox" must be
   * Sora 600 in THE orange (brand.md §1) and a canvas has no webfonts.
   */
  headDataUrl: string | null;
  wordmarkDataUrl: string | null;
  bylineDataUrl: string | null;
  wordmark: string;
  /**
   * Attribution text for the canvas fallback ("by Codefox" by default, empty
   * for none). The shipped `bylineDataUrl` render still wins when it decodes;
   * this is what gets drawn when it doesn't — and on a renamed install it must
   * not say Codefox.
   */
  byline: string;
  /**
   * The tile's two brand faces as base64 TTFs (no `data:` prefix), read from
   * `assets/tile/fonts` — Sora for display, Source Sans 3 for body (the fleet
   * type stack). The bot image's `system-ui` resolves to WenQuanYi Zen Hei, a
   * CJK font, so the tile registers these itself as BufferSource FontFaces
   * under private family names. Null when the file is missing or unreadable:
   * the tile then draws in its fallback stack. Optional so installers and
   * fixtures that predate the faces keep compiling.
   */
  displayFontB64?: string | null;
  bodyFontB64?: string | null;
  /** Hint line at the bottom of the card. */
  helpHint: string;
  /**
   * The breathing glow behind the stack, as an "r,g,b" triple. Optional so
   * fixtures keep compiling; unset is the Arctic accent. A tenant tile wears a
   * neutral one, since Arctic's blue behind a customer's logo is our brand.
   */
  glowRgb?: string;
  /** Small on purpose — Meet upscales, and encode cost tracks pixels. */
  width: number;
  height: number;
  fps: number;
  /**
   * The frame rate of a RESTING tile: no beat or presentation pending or
   * running, not recording, nothing newly changed. Its only motion is the
   * breath (sin(t·1.2), a ~5.2 s period), and a canvas track carries a frame
   * only when the canvas is painted, so painting it at `fps` for a whole call
   * paid capture and encode for frames that barely differ. The loop still
   * ticks at `fps` and a resting tick paints every round(fps / idleFps)-th
   * time (see `onTick`). Unset, or not below `fps`: every tick paints, which
   * is the tile exactly as it was before this existed.
   */
  idleFps?: number;
  /** The motion library. EMPTY = beats off, i.e. exactly yesterday's tile. */
  beats: CameraBeat[];
  /** Seconds between automatic stings; 0 = none (the join beat still fires). */
  stingEverySec: number;
  /**
   * Whether this page will accept a PRESENTATION at all (see
   * `CameraPresentation`). Default-off end to end: a tile installed without it
   * has no `register`, refuses `present`, and is byte-for-byte the tile that
   * shipped before the primitive existed. The flag is here — inside the opts
   * that are serialized into the page — rather than only on the service, so a
   * page that was never meant to present cannot be talked into it over CDP.
   */
  presentation: boolean;
  /**
   * Teams compatibility for its camera lifecycle: inline beat assets, count
   * peer connections for sender diagnostics, and no silent stand-in
   * microphone. (The canvas track's identity is aligned with the synthetic
   * device on every platform, and a mixed mic+camera request with no
   * microphone keeps its virtual video on every platform.)
   *
   * Zoom's web client has the same mixed-request lifecycle and opts in through
   * the same flag (worker/real.ts). The name is historical — Teams is where
   * this was first needed — not a statement that Teams is the only caller.
   */
  teamsCompatibility: boolean;
}

/** State the worker pushes (pushCameraState) as it changes — never polled. */
export interface CameraState {
  recording: boolean;
}

/** Count/boolean-only health from the page camera shim. Never includes media. */
export interface VirtualCameraDiagnostics {
  version: 1;
  patchInstalled: boolean;
  canvasReady: boolean;
  contextReady: boolean;
  videoRequests: number;
  videoSuccesses: number;
  videoFailures: number;
  verifyCalls: number;
  verifySuccesses: number;
  streamsCreated: number;
  tracksCreated: number;
  liveTracks: number;
  endedTracks: number;
  enumerateCalls: number;
  drawTicks: number;
}

/** Numeric/boolean-only outbound video health. Never contains media or IDs. */
export interface VirtualCameraSenderDiagnostics {
  h264ReceiverCodecs: number;
  peerConnectionsSeen: number;
  peerConnectionsCurrent: number;
  videoSendersCurrent: number;
  syntheticVideoSendersCurrent: number;
  liveSyntheticVideoSendersCurrent: number;
  outboundVideoReports: number;
  outboundVideoBytesSent: number;
  outboundVideoPacketsSent: number;
  outboundVideoFramesEncoded: number;
  outboundVideoFramesSent: number;
  senderStatsErrors: number;
}

export function setupVirtualCamera(opts: CameraPageOpts): void {
  try {
    const md = navigator.mediaDevices;
    if (!md || typeof md.getUserMedia !== "function") return;
    const realGum = md.getUserMedia.bind(md);
    const realEnumerate = md.enumerateDevices ? md.enumerateDevices.bind(md) : null;

    const state = { recording: false, recStartedAt: 0 };
    let videoRequests = 0;
    let videoSuccesses = 0;
    let videoFailures = 0;
    let verifyCalls = 0;
    let verifySuccesses = 0;
    let streamsCreated = 0;
    let tracksCreated = 0;
    let enumerateCalls = 0;
    let drawTicks = 0;
    /**
     * Something changed that a resting tile must show on the very next tick
     * rather than a stride later (see `onTick`). Starts true: the first tick
     * always paints, and that frame is where the hero clip is primed.
     */
    let repaint = true;
    const recentTracks: MediaStreamTrack[] = [];
    const syntheticTracks = new WeakSet<MediaStreamTrack>();
    const syntheticStreams = new WeakSet<MediaStream>();
    const peerConnections = new Set<RTCPeerConnection>();
    let senderStatsErrors = 0;
    const pixelScale = opts.teamsCompatibility ? 2 : 1;
    // A short, bounded event trace for diagnosing a client that shows its
    // camera ON yet publishes nothing (signed-in Teams). Device
    // constraints and outcomes only, never media or meeting content.
    const trace: string[] = [];
    const note = (line: string): void => {
      try {
        trace.push(`${Math.round(performance.now())} ${line}`.slice(0, 400));
        if (trace.length > 80) trace.splice(0, trace.length - 80);
      } catch {
        /* diagnostic only */
      }
    };
    const brief = (value: unknown): string => {
      try {
        return JSON.stringify(value) ?? String(value);
      } catch {
        return "?";
      }
    };

    // The tile's canvas is created LAZILY on the first video request, so the
    // getUserMedia patch below is installed even if canvas setup would throw —
    // and once patched, a video request can never reach the real camera.
    let canvas: HTMLCanvasElement | null = null;
    let ctx: CanvasRenderingContext2D | null = null;
    let logo: HTMLImageElement | null = null;
    let head: HTMLImageElement | null = null;
    let name: HTMLImageElement | null = null;
    let byline: HTMLImageElement | null = null;

    // ---- The participant stack ---------------------------------------------
    // Google Meet draws a participant as a centred avatar with the name beneath
    // it, and the bot IS a participant (founder ruling) — so the
    // idle tile is a centred HEAD, the ARCTIC MEET name beneath it, and the "by
    // Codefox" byline beneath that. A head-left lockup read as somebody's logo
    // card dropped into the call.
    //
    // The stack's INK BBOX centres on the tile's own centre — dead centre, both
    // axes, the way Meet centres a participant's avatar (founder ruling).
    // Centring it in the band above the status block instead floated it
    // ~79 px high and left a dead band underneath. The status block is not a
    // reserved band the stack sizes itself around; it is a floor the stack must
    // clear, which camera.test.ts checks against what was actually drawn.
    //
    // These five numbers are the tile's layout, and they are shared BY COPY:
    // scripts/render-tile-cards.mjs spells them under the same names in its
    // LAYOUT block and bakes the endpoint cards this draw crossfades with. It
    // cannot be imported from here (this function is serialized into the page —
    // see the file docblock), so camera.test.ts's "the layout contract" reads
    // both files and fails the moment they disagree.
    /** Head ink height / tile height. Avatar-scale: the dominant element. */
    const HEAD_FRACTION = 0.365;
    /** ARCTIC MEET ink width / tile width. */
    const NAME_FRACTION = 0.4;
    /** "by Codefox" ink width / tile width — subordinate to the name. */
    const BYLINE_FRACTION = 0.175;
    /** Head ink → name ink gap / tile height. */
    const GAP_HEAD_NAME = 0.045;
    /** Name ink → byline ink gap / tile height. */
    const GAP_NAME_BYLINE = 0.033;

    // ---- The tile's own faces ----------------------------------------------
    // The bot image's system-ui resolves to WenQuanYi Zen Hei (a CJK font),
    // so every live text on the tile is set in the fleet type stack — Sora
    // display, Source Sans 3 body (brand ruling) — registered below from
    // bytes the service inlines into the opts. Private family names keep the
    // faces off the meeting page's own text; the rest of each stack is what
    // draws until (and unless) the faces land.
    const DISPLAY_STACK = 'CfxTileDisplay, "Liberation Sans", Arial, sans-serif';
    const BODY_STACK = 'CfxTileBody, "Liberation Sans", Arial, sans-serif';

    // ---- Fallback rows, pre-rendered ---------------------------------------
    // A fallback TEXT row must breathe like the artwork rows, but per-frame
    // fillText quantises the font to whole pixels (25/26/27 px at this
    // amplitude), so a tenant-branded tile — whose name IS text, having no
    // wordmark render — pops against rows that scale continuously. The fix is
    // what the shipped renders already do: rasterise the row ONCE at 2× its
    // resting size, then let drawImage scale the bitmap continuously. Built
    // lazily on first use; the first frame can run before the renders decode,
    // so even a fully shipped tile may rasterise a row it never needs again —
    // each row costs one rasterise at most. A page with no offscreen 2D
    // context (jsdom) keeps the direct-text path in drawIdle — the identity
    // zone is never blank either way.
    const PRERENDER_SCALE = 2;
    /** Resting (scale = 1) heights of the text fallbacks — their font sizes. */
    const NAME_ROW_PX = 26;
    const BYLINE_ROW_PX = 19;
    /**
     * A row rasterised for drawImage. The bitmap is PADDED around the px-tall
     * text band: a bitmap exactly px tall clips tall glyphs (accented
     * capitals, the bottoms of @ and Ç). drawIdle maps the padding back off
     * the tile, so the row's layout box is exactly what the unpadded row's
     * was.
     */
    interface TextRow {
      bmp: HTMLCanvasElement;
      /** The text band's raster height (resting row px × PRERENDER_SCALE). */
      px: number;
      /** Vertical padding above and below the band, in raster px. */
      pad: number;
    }
    let nameRow: TextRow | null | undefined; // undefined = not yet attempted
    const nameRowBitmap = (): TextRow | null => {
      if (nameRow !== undefined) return nameRow;
      nameRow = null;
      const bmp = document.createElement("canvas");
      const oc = bmp.getContext("2d");
      if (oc) {
        // The direct path's register, at 2×: 600 in den ink dark #F3EEE2
        // (--brand-den-ink-dark), centred on the row.
        const px = NAME_ROW_PX * PRERENDER_SCALE;
        const pad = Math.ceil(0.5 * px); // tall-glyph room above and below
        const padX = Math.ceil(0.1 * px); // …and a little at the edges
        const font = "600 " + px + "px " + DISPLAY_STACK;
        oc.font = font;
        bmp.width = Math.max(1, Math.ceil(oc.measureText(opts.wordmark).width) + 2 * padX);
        bmp.height = px + 2 * pad;
        // Assigning width resets the context — restate it before painting.
        oc.font = font;
        oc.fillStyle = "#F3EEE2";
        oc.textAlign = "center";
        oc.textBaseline = "middle";
        oc.fillText(opts.wordmark, bmp.width / 2, pad + px / 2);
        nameRow = { bmp, px, pad };
      }
      return nameRow;
    };
    let bylineRow: TextRow | null | undefined; // undefined = not yet attempted
    const bylineRowBitmap = (): TextRow | null => {
      if (bylineRow !== undefined) return bylineRow;
      bylineRow = null;
      // The two-tone device, spelled exactly as the direct path spells it:
      // "by" in the styleguide's on-ink grey #9C9186, the attributed word at
      // 600 — in THE orange #E9843A (core.json machine.accent) only when it is
      // ours, otherwise the tile's own ink.
      const match = /^(by\s+)(.*)$/i.exec(opts.byline);
      const prefix = match ? match[1] : "";
      const attributed = match ? match[2] : opts.byline;
      const bmp = document.createElement("canvas");
      const oc = bmp.getContext("2d");
      if (oc) {
        const px = BYLINE_ROW_PX * PRERENDER_SCALE;
        const pad = Math.ceil(0.5 * px); // tall-glyph room, as the name row
        const padX = Math.ceil(0.1 * px);
        const byFont = "400 " + px + "px " + DISPLAY_STACK;
        const attrFont = "600 " + px + "px " + DISPLAY_STACK;
        oc.font = byFont;
        const byW = oc.measureText(prefix).width;
        oc.font = attrFont;
        bmp.width = Math.max(1, Math.ceil(byW + oc.measureText(attributed).width) + 2 * padX);
        bmp.height = px + 2 * pad;
        // Assigning width resets the context — restate it before painting.
        oc.textAlign = "left";
        oc.textBaseline = "middle";
        oc.font = attrFont;
        oc.fillStyle = attributed === "Codefox" ? "#E9843A" : "#F3EEE2";
        oc.fillText(attributed, padX + byW, pad + px / 2);
        oc.font = byFont;
        oc.fillStyle = "#9C9186";
        oc.fillText(prefix, padX, pad + px / 2);
        bylineRow = { bmp, px, pad };
      }
      return bylineRow;
    };

    /**
     * One inlined face → a registered FontFace. The BYTES are the source, not
     * a url(data:) string: a BufferSource is not a fetch, so the meeting
     * page's CSP has nothing to block. The weight range is the face's own wght
     * axis (Sora 100–800, Source Sans 3 200–900), so the canvas can pick any
     * weight the stacks below ask for. Best-effort end to end — no FontFace
     * here, no document.fonts, a buffer that won't parse: null, and the tile
     * draws on in the fallback stack.
     */
    const registerFace = (
      family: string,
      b64: string | null | undefined,
      weight: string,
    ): Promise<FontFace> | null => {
      if (!b64) return null;
      try {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const face = new FontFace(family, bytes.buffer, { weight });
        // `add` is Set-like on FontFaceSet in the platform; this TS lib's
        // FontFaceSet predates that declaration.
        (document.fonts as unknown as { add(f: FontFace): void }).add(face);
        return face.load();
      } catch {
        return null;
      }
    };
    /**
     * Register the inlined faces — called from ensureCanvas, i.e. on the FIRST
     * video request and nowhere else: a page full of blank or cross-origin
     * iframes must not decode two fonts for a tile they never draw, and
     * nothing here runs before the getUserMedia patch is installed. A face
     * that LANDS may find the pre-rendered rows already built in the fallback
     * face — drop them so the next frame rasterises in the real one. Per-frame
     * text (status, hint) picks the face up by itself. A face that fails
     * changes nothing.
     */
    const registerTileFaces = (): void => {
      for (const load of [
        registerFace("CfxTileDisplay", opts.displayFontB64, "100 800"),
        registerFace("CfxTileBody", opts.bodyFontB64, "200 900"),
      ]) {
        load?.then(
          () => {
            nameRow = undefined;
            bylineRow = undefined;
            repaint = true;
          },
          () => {},
        );
      }
    };

    // ---- The beat engine ---------------------------------------------------
    // A beat is IDLE → (wait for the glow to match the cards) → MORPH (clip) →
    // HOLD (end card) → RETURN (reverse clip, or the designed crossfade) →
    // IDLE, stepped
    // from draw() off the wall clock — no second timer to drift against the
    // paint. Fail-closed in the file's usual asymmetry: ANY beat asset that
    // won't decode kills ALL beats and the tile falls back to the idle card,
    // while the camera path is never touched.
    const beats = opts.beats || [];
    /**
     * Presentations, registered at runtime (see `CameraPresentation`). The
     * LIBRARY is fixed at install and never mutated, so the two share ONE index
     * space with the library's slots reserved up front: 0…beats.length-1 is the
     * library, beats.length+j is `shows[j]`. That is what lets every part of the
     * engine below — startBeat, stepBeat, drawBeat, stopBeat — stay exactly as
     * it was and treat a presentation as the beat it structurally is.
     *
     * It also keeps the two apart where they must be: `nextSting` and
     * `heroIndex` iterate `beats.length`, so a registered show is unreachable
     * from the rotation and from the join by construction rather than by a
     * filter someone could later drop.
     */
    const shows: CameraPresentation[] = [];
    /**
     * How many presentations may be live at once. A meeting registers one, and
     * a re-upload after a bot restart re-registers the SAME id (which replaces
     * rather than appends) — so this cap is only ever reached by a caller
     * behaving unexpectedly, and it exists so that such a caller cannot grow the
     * page's element list without bound over a long call.
     */
    const MAX_SHOWS = 4;
    const BLEND_MS = 400; // first/last of a clip, blended onto the canon cards
    const FADE_MS = 700; // the designed crossfade return
    const CLIP_MS = 5000; // assumed length of a clip whose duration won't resolve
    const STALL_MS = 2000; // grace after that before a silent clip is advanced
    const beat = {
      mode: "idle" as "idle" | "morph" | "hold" | "return",
      cur: -1, // index into the shared space above
      t0: 0, // wall clock at the start of this mode
      endsAt: 0, // wall clock the HOLD gives way (phase-gated — see toHold)
      clipMs: 0, // length of the clip playing in this mode
      reverse: false, // this return leg is a reverse clip, not the crossfade
      ended: false, // the playing clip fired `ended`
      pending: false, // scheduled, waiting on the phase gate
      // An empty library means nothing to play — UNLESS the page may still be
      // handed a presentation, which is a whole engine's worth of reason to
      // stay alive. Both off is the tile exactly as it was before beats existed.
      disabled: beats.length === 0 && !opts.presentation,
    };
    const clips: (HTMLVideoElement | null)[] = [];
    const backs: (HTMLVideoElement | null)[] = []; // reverse clips, null where absent
    const cards: (HTMLImageElement | null)[] = []; // decoded end cards
    const bag: number[] = []; // shuffle bag over the rotation entries
    let lastSting = -1;
    /** The entry behind a shared-space index — library beat or presentation. */
    const entryAt = (i: number): { holdMs: number } | null =>
      i < 0 ? null : i < beats.length ? beats[i] : shows[i - beats.length] || null;

    const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
    /**
     * ms from `nowMs` to the next instant the LIVE tile is drawn exactly as the
     * cards are BAKED — a zero crossing of sin(t·1.2), i.e. `pulse = 0.5`.
     *
     * Deliberately NOT a trough, which is what this waited for earlier.
     * The endpoint cards are baked at mid-breath
     * (scripts/render-tile-cards.mjs: `pulse = 0.5` → glow alpha 0.33, radius
     * 162.5, stack scale 1.00) and they are BOTH the crossfade partner and
     * every clip's pinned first/last frame — so mid-breath is the one phase at
     * which the live draw and the artwork agree on all three at once. A trough
     * (sin = −1) is the phase where they agree least: alpha 0.28, radius 150,
     * scale 0.97 against the card's 0.33 / 162.5 / 1.00. Measured in a real
     * Chromium, the tile the gate hands over on went from 4.49 to 0.62 mean
     * abs error per channel against `assets/tile/arctic-card.png` — and 0.62
     * is the floor, being what the same pair measures when the phase is frozen
     * at mid-breath by hand (assets/README.md records 0.66 for that pair).
     *
     * A zero crossing comes twice a breath, so the wait is never more than half
     * a period (~2.62 s) rather than a whole one — which is also what stops a
     * beat from parking on a static card long enough to read as a frozen
     * participant (see ZERO_HOLD_GATE_MS).
     */
    const msToGlowMatch = (nowMs: number): number => {
      // Modulo π, not 2π: sin is zero every half period. The second `+ π` and
      // modulo are because JS's % keeps the sign of the dividend.
      const phase = ((((nowMs / 1000) * 1.2) % Math.PI) + Math.PI) % Math.PI;
      return (((Math.PI - phase) % Math.PI) / 1.2) * 1000;
    };
    /**
     * The most a beat that declared NO hold may still wait on the phase gate.
     *
     * `wink` is the liveness beat: it holds for 0 ms precisely because its whole
     * job is to prove the tile is not a frozen image. The end card is a still —
     * no breathing glow, no breathing stack — so waiting out a full gate on it
     * hands the Meet grid exactly the frozen participant the beat exists to
     * disprove. Under the cap the return simply starts off-phase, which is what
     * the 400/700 ms dissolves are for; a beat that asked to hold is unaffected.
     */
    const ZERO_HOLD_GATE_MS = 600;

    const stopBeat = (): void => {
      beat.mode = "idle";
      beat.cur = -1;
      beat.ended = false;
      // A beat can also end OUTSIDE draw (failBeats on an element error); the
      // resting tile replaces its last frame on the next tick, not a stride on.
      repaint = true;
      for (let i = 0; i < clips.length; i++) {
        try {
          clips[i]?.pause();
          backs[i]?.pause();
        } catch {
          /* a paused-by-teardown element is what we wanted anyway */
        }
      }
    };
    /** A broken flourish disables the flourish — never the camera. */
    const failBeats = (): void => {
      beat.disabled = true;
      beat.pending = false;
      stopBeat();
    };
    /**
     * A broken PRESENTATION disables only itself.
     *
     * Deliberately narrower than failBeats, and the asymmetry is the point. The
     * library ships inside the image: one unreadable clip there means the build
     * is wrong, and taking the whole flourish down is the honest response. A
     * presentation arrives at runtime over the network — a single one failing
     * says nothing about the tile, and must not cost the meeting its shipped
     * motion. Nulling the clip slot IS the disable: `startBeat` already refuses
     * an absent element, and `present` reports it as unavailable.
     *
     * The reverse direction is not symmetric and should not be: an engine that
     * has failed closed (failBeats) refuses presentations too, because at that
     * point we no longer know the tile can come back.
     */
    const failShow = (idx: number): void => {
      if (idx < beats.length) return; // never reachable for a library slot
      clips[idx] = null;
      cards[idx] = null;
      if (beat.cur === idx) {
        beat.pending = false;
        stopBeat();
      }
    };

    const clipLength = (v: HTMLVideoElement): number => {
      const d = v.duration;
      return typeof d === "number" && isFinite(d) && d > 0 ? d * 1000 : CLIP_MS;
    };
    const playClip = (v: HTMLVideoElement): void => {
      try {
        v.currentTime = 0;
        const p = v.play() as unknown as Promise<void> | undefined;
        // Muted autoplay is allowed without a gesture; a rejection here means
        // something else is wrong with the element, so drop beats entirely.
        if (p && typeof p.catch === "function") p.catch(failBeats);
      } catch {
        failBeats();
      }
    };
    const makeClip = (url: string, onError: () => void, eager?: boolean): HTMLVideoElement => {
      const v = document.createElement("video");
      v.muted = true; // the ONLY kind of autoplay Chromium allows unprompted
      // The clips come from the bot-service's own origin, so this element must
      // ask for them WITH CORS — set before .src, or the load starts without
      // it. A non-CORS-clean video drawn onto the canvas taints it, and a
      // tainted canvas kills captureStream() — i.e. the bot's video — in a live
      // meeting. With it, a response missing Access-Control-Allow-Origin fails
      // the element instead, which merely fails the beat closed.
      v.crossOrigin = "anonymous";
      // Metadata only. These elements are created inside the first
      // getUserMedia — i.e. in Meet's green room, mid-join — and "auto" pulled
      // the whole 4.2 MB library through that moment for a hero beat that fires
      // after the greeting and stings that are ten minutes away. "metadata" is
      // the floor rather than "none" because the engine needs `duration` to
      // schedule a beat (clipLength) before it plays anything. The hero alone is
      // primed, later, from the draw loop — see primeHero.
      //
      // A PRESENTATION is `eager` instead: registering one is the service saying
      // "this is about to play in front of a meeting", seconds before it does.
      // Separating register from present exists precisely so the fetch happens
      // then, and not while an operator waits on a cold one.
      v.preload = eager ? "auto" : "metadata";
      v.addEventListener("error", onError);
      v.addEventListener("ended", () => {
        beat.ended = true;
      });
      v.src = url;
      return v;
    };

    const heroIndex = (): number => {
      for (let i = 0; i < beats.length; i++) if (beats[i].hero) return i;
      return -1;
    };
    /**
     * Buffer the JOIN clip — and only that one — off the join's critical path.
     *
     * Called from the first frame the tile actually paints, which is the
     * earliest moment we know getUserMedia has returned and the green room is
     * behind us. The rotation clips stay on `preload="metadata"`: the first
     * sting is `cameraStingSec` (10 minutes) away and they can buffer then.
     *
     * An optimisation, so it is total: a refusal here costs a slower first
     * morph, never a beat. A clip that genuinely cannot LOAD is unaffected —
     * it fires the `error` listener makeClip attached and still fails all beats
     * closed, exactly as before.
     */
    let primed = false;
    const primeHero = (): void => {
      primed = true;
      const v = beat.disabled ? null : clips[heroIndex()];
      if (!v) return;
      try {
        v.preload = "auto";
        v.load();
      } catch {
        /* an element that won't re-load will still load when it is played */
      }
    };
    /** Shuffle bag over the rotation entries: every clip before any repeat. */
    const nextSting = (): number => {
      if (bag.length === 0) {
        for (let i = 0; i < beats.length; i++) if (!beats[i].hero) bag.push(i);
        // A hero-only library still stings — with one clip there is nothing to
        // rotate, and a silent tile every 10 minutes is the worse answer.
        if (bag.length === 0) for (let i = 0; i < beats.length; i++) bag.push(i);
        for (let i = bag.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          const swap = bag[i];
          bag[i] = bag[j];
          bag[j] = swap;
        }
        // pop() takes from the END: if the refilled bag would replay the beat
        // that just ran, push that one deeper.
        if (bag.length > 1 && bag[bag.length - 1] === lastSting) {
          const swap = bag[bag.length - 1];
          bag[bag.length - 1] = bag[0];
          bag[0] = swap;
        }
      }
      if (bag.length === 0) return -1;
      const idx = bag.pop() as number;
      lastSting = idx;
      return idx;
    };

    const startBeat = (idx: number): void => {
      beat.pending = false;
      const v = clips[idx];
      if (beat.disabled || !v || beat.mode !== "idle") return;
      beat.cur = idx;
      beat.mode = "morph";
      beat.t0 = Date.now();
      beat.ended = false;
      beat.clipMs = clipLength(v);
      playClip(v);
    };
    /** The page-side trigger. False = unavailable or busy; never throws. */
    const fireBeat = (kind: "join" | "sting"): boolean => {
      // No canvas = no tile on screen yet (Meet has not asked for video), so
      // there is nothing to morph. Beats never create the camera themselves.
      if (beat.disabled || beat.pending || beat.mode !== "idle" || !canvas) return false;
      const idx = kind === "join" ? heroIndex() : nextSting();
      if (idx < 0 || !clips[idx]) return false;
      beat.pending = true;
      setTimeout(() => startBeat(idx), msToGlowMatch(Date.now()));
      return true;
    };

    // ---- Presentations ------------------------------------------------------
    // The runtime half of the beat engine. Everything below is validation and
    // bookkeeping; the PLAYING is `startBeat`, unchanged, because a presentation
    // is a beat that happens to have arrived late.

    /**
     * An absolute http(s) URL and nothing else.
     *
     * The page is the one component here a meeting can reach, so it does not
     * take a URL on trust even from its own service: a `javascript:` or `data:`
     * string reaching a media element is the shape of the mistake worth
     * foreclosing structurally, and a relative one would resolve against
     * meet.google.com — the single origin these assets can never come from
     * (beatAssets.ts). Deliberately NOT a check that it is OUR origin: the
     * installer is what decides where assets live (config.selfOrigin), and
     * duplicating that judgement in the page would only let the two disagree.
     */
    const absoluteUrl = (v: unknown): v is string =>
      typeof v === "string" &&
      v.length > 0 &&
      v.length <= 2048 &&
      (v.slice(0, 7).toLowerCase() === "http://" || v.slice(0, 8).toLowerCase() === "https://");

    /**
     * Take a presentation, or refuse it. Never throws, and never half-registers:
     * a descriptor that fails any check leaves no element behind, because a
     * <video> pointed at a URL that 404s is exactly how a beat dies mid-morph.
     */
    const registerShow = (raw: unknown): boolean => {
      if (!opts.presentation || beat.disabled) return false;
      if (!raw || typeof raw !== "object") return false;
      const d = raw as Partial<CameraPresentation>;
      if (typeof d.id !== "string" || d.id.length === 0 || d.id.length > 128) return false;
      if (!absoluteUrl(d.clipUrl) || !absoluteUrl(d.endCardUrl)) return false;
      if (typeof d.holdMs !== "number" || !isFinite(d.holdMs) || d.holdMs < 0) return false;
      const show: CameraPresentation = {
        id: d.id,
        clipUrl: d.clipUrl,
        endCardUrl: d.endCardUrl,
        holdMs: d.holdMs,
      };

      // Same id ⇒ same slot. A bot that restarted re-uploads its artifact and
      // re-registers it; appending would leave the old element (and its buffered
      // bytes) behind for the rest of the call.
      let j = -1;
      for (let i = 0; i < shows.length; i++) if (shows[i].id === show.id) j = i;
      if (j < 0 && shows.length >= MAX_SHOWS) {
        // At the cap, reuse the oldest slot that is not on screen. Only an
        // unexpected caller gets here; the alternative is refusing every further
        // presentation for the rest of the meeting.
        j = beats.length + 0 === beat.cur ? 1 : 0;
      }
      const idx = beats.length + (j < 0 ? shows.length : j);
      // Replacing what is currently playing would swap the element out from
      // under the draw loop. Refuse instead — the caller can ask again.
      if (beat.cur === idx && beat.mode !== "idle") return false;
      try {
        clips[idx]?.pause();
      } catch {
        /* an element being replaced is on its way out either way */
      }
      try {
        clips[idx] = makeClip(show.clipUrl, () => failShow(idx), true);
        cards[idx] = null;
        backs[idx] = null; // a presentation is never played backwards
        const card = new Image();
        card.crossOrigin = "anonymous"; // the canvas-taint contract, as everywhere
        card.onload = () => {
          cards[idx] = card;
        };
        // No shipped card means no legal resting frame — so no presentation.
        card.onerror = () => failShow(idx);
        card.src = show.endCardUrl;
      } catch {
        // No <video>/<img> in this page: refuse cleanly rather than register a
        // show that could never play.
        clips[idx] = null;
        cards[idx] = null;
        return false;
      }
      if (j < 0) shows.push(show);
      else shows[j] = show;
      return true;
    };

    /**
     * Play a registered presentation. Unlike `fireBeat` this ANSWERS: something
     * on the other side of the CDP boundary is telling an operator whether the
     * thing they pressed is about to happen in front of a meeting, and "false"
     * cannot be the whole of that.
     */
    const presentShow = (id: unknown): CameraPresentResult => {
      // No canvas = no tile on screen (the meeting never asked for video), so
      // there is nothing to morph. A presentation never creates the camera.
      if (!opts.presentation || beat.disabled || !canvas) return "unavailable";
      if (typeof id !== "string") return "unknown";
      let j = -1;
      for (let i = 0; i < shows.length; i++) if (shows[i].id === id) j = i;
      if (j < 0) return "unknown";
      const idx = beats.length + j;
      if (!clips[idx]) return "unavailable"; // registered, then failed to load
      if (beat.pending || beat.mode !== "idle") return "busy";
      beat.pending = true;
      setTimeout(() => startBeat(idx), msToGlowMatch(Date.now()));
      return "scheduled";
    };

    const toHold = (nowMs: number): void => {
      try {
        clips[beat.cur]?.pause();
      } catch {
        /* see stopBeat */
      }
      beat.mode = "hold";
      beat.t0 = nowMs;
      beat.ended = false;
      const rv = backs[beat.cur];
      beat.reverse = Boolean(rv);
      const hold = Math.max(0, entryAt(beat.cur)?.holdMs || 0);
      const holdEnd = nowMs + hold;
      // BOTH return legs end by dissolving a card baked at mid-breath into the
      // live, breathing tile, so both are gated on the instant the LIVE TILE
      // TAKES THE FRAME — which is the END of the leg, not its start. A reverse
      // clip is not exempt: it "carries its own light" only while it is on
      // screen, and its last frame is a baked card like any other.
      //
      // The end is what matters because neither leg has a discontinuity to
      // hide. The crossfade opens on the card at alpha 1 (card over card) and
      // closes on the live tile; a reverse clip opens on the card under its own
      // first frame and closes with its last 400 ms dissolving off the live
      // idle (drawBeat's fadeOut arm). Either way the composite travels from
      // the card to the live tile — so if the live tile at the END is drawn
      // exactly as the card is baked, it travels nowhere and the whole
      // transition is invisible. Hence each leg's own length in the sum.
      const returnMs = rv ? clipLength(rv) : FADE_MS;
      const gate = msToGlowMatch(holdEnd + returnMs);
      // …but never at the cost of freezing the tile: see ZERO_HOLD_GATE_MS.
      beat.endsAt = holdEnd + (hold > 0 ? gate : Math.min(gate, ZERO_HOLD_GATE_MS));
    };
    const toReturn = (nowMs: number): void => {
      beat.mode = "return";
      beat.t0 = nowMs;
      beat.ended = false;
      const rv = beat.reverse ? backs[beat.cur] : null;
      beat.reverse = Boolean(rv);
      if (rv) {
        beat.clipMs = clipLength(rv);
        playClip(rv);
      }
    };
    const stepBeat = (nowMs: number): void => {
      const overrun = nowMs - beat.t0 >= beat.clipMs + STALL_MS;
      if (beat.mode === "morph") {
        // `ended` is the real cue; the overrun is the guard against a clip that
        // stalls mid-decode and would otherwise freeze the tile.
        if (beat.ended || overrun) toHold(nowMs);
      } else if (beat.mode === "hold") {
        if (nowMs >= beat.endsAt) toReturn(nowMs);
      } else if (beat.mode === "return") {
        if (beat.reverse ? beat.ended || overrun : nowMs - beat.t0 >= FADE_MS) stopBeat();
      }
    };

    const clock = (sec: number): string => {
      const m = Math.floor(sec / 60);
      const s = Math.floor(sec % 60);
      return m + ":" + (s < 10 ? "0" + s : String(s));
    };
    const statusLine = (nowMs: number): string =>
      state.recording ? "REC " + clock((nowMs - state.recStartedAt) / 1000) : "";

    /** Den ground dark (--brand-den-ground-dark) — the tile's floor. */
    const drawGround = (c: CanvasRenderingContext2D): void => {
      c.fillStyle = "#15130E";
      c.fillRect(0, 0, opts.width, opts.height);
    };

    /** The resting tile: ground, breathing glow, participant stack. No status. */
    const drawIdle = (c: CanvasRenderingContext2D, nowMs: number): void => {
      const w = opts.width;
      const h = opts.height;
      const t = nowMs / 1000;
      const pulse = 0.5 + 0.5 * Math.sin(t * 1.2); // slow breathing, ~5s cycle

      // Den-ink field with a soft arctic-accent glow that breathes behind the
      // head. Glow = Arctic accent.dark #7FB9D8 → rgb(127,185,216)
      // (products.json, id "recall").
      drawGround(c);
      const glowRgb = opts.glowRgb || "127,185,216";
      const glow = c.createRadialGradient(w / 2, h / 2 - 14, 10, w / 2, h / 2 - 14, 150 + 25 * pulse);
      glow.addColorStop(0, "rgba(" + glowRgb + "," + (0.28 + 0.1 * pulse).toFixed(3) + ")");
      glow.addColorStop(1, "rgba(" + glowRgb + ",0)");
      c.fillStyle = glow;
      c.fillRect(0, 0, w, h);

      // ONE uniform scale over sizes AND gaps, so the stack breathes about its
      // own centre and nothing inside it drifts relative to anything else.
      const scale = 1 + 0.03 * Math.sin(t * 1.2);
      // Every row measures itself off the decoded artwork, exactly as the card
      // renderer does — same PNGs, same fractions — so a card→live crossfade
      // has nothing to jump over. A row whose asset never decoded degrades on
      // its own; the identity zone is never left blank.
      const headImg = head || logo; // the split head, then the legacy fox.png
      // An empty name or byline is a row the install left off (a tenant
      // picture already names it; a byline that repeats the name), so it
      // takes no height and no gap and the rest re-centres.
      const showName = !!name || !!opts.wordmark;
      const showByline = !!opts.byline;
      const headH = headImg ? h * HEAD_FRACTION * scale : 0;
      const gapHead = headImg && (showName || showByline) ? h * GAP_HEAD_NAME * scale : 0;
      const nameW = w * NAME_FRACTION * scale;
      // The fallbacks' heights are their font sizes, so a missing render costs
      // the stack its artwork, never its geometry.
      const nameH = !showName ? 0 : name ? (nameW * name.height) / name.width : NAME_ROW_PX * scale;
      const gapByline = showName && showByline ? h * GAP_NAME_BYLINE * scale : 0;
      const bylineW = w * BYLINE_FRACTION * scale;
      const bylineH = !showByline ? 0 : byline ? (bylineW * byline.height) / byline.width : BYLINE_ROW_PX * scale;
      const stackH = headH + gapHead + nameH + gapByline + bylineH;
      // Dead centre: the stack's ink bbox straddles h/2, like any participant's
      // avatar. `stackH` is a sum of INK heights (every render is ink-tight),
      // so this centres the ink and not some padded box around it.
      let y = (h - stackH) / 2;

      if (headImg) {
        const headW = (headH * headImg.width) / headImg.height;
        c.drawImage(headImg, (w - headW) / 2, y, headW, headH);
        y += headH + gapHead;
      }
      c.textBaseline = "middle";
      if (!showName) {
        /* no name row on this tile, draw nothing */
      } else if (name) {
        c.drawImage(name, (w - nameW) / 2, y, nameW, nameH);
      } else {
        const row = nameRowBitmap();
        if (row) {
          // The pre-rendered name row: same band position and centring as the
          // direct text, but scaled as a bitmap — no whole-pixel font steps.
          // The glyph padding maps back OFF the tile (k scales raster → tile),
          // so the px-tall band lands exactly on the unpadded row's box.
          const k = nameH / row.px;
          const rowW = row.bmp.width * k;
          c.drawImage(row.bmp, (w - rowW) / 2, y - row.pad * k, rowW, row.bmp.height * k);
        } else {
          // No offscreen canvas to pre-render into (jsdom): the direct text
          // degrade. Canvas has no webfonts and Montserrat is the lockup face,
          // so a name that never decoded degrades to the product name in the
          // UI register. Text ink = den ink dark #F3EEE2 → rgb(243,238,226)
          // (--brand-den-ink-dark).
          c.fillStyle = "#F3EEE2";
          c.font = "600 " + Math.round(nameH) + "px " + DISPLAY_STACK;
          c.fillText(opts.wordmark, w / 2, y + nameH / 2);
        }
      }
      y += nameH + gapByline;
      if (!opts.byline) {
        /* attribution turned off for this install — draw nothing */
      } else if (byline && opts.byline === "by Codefox") {
        // The shipped render says "by Codefox" in the type it has to be set in;
        // it may only be used when that is still what this install attributes.
        c.drawImage(byline, (w - bylineW) / 2, y, bylineW, bylineH);
      } else {
        const row = bylineRowBitmap();
        if (row) {
          // The pre-rendered byline: the same two-tone device, scaled as a
          // bitmap like every other row, glyph padding mapped back off the
          // tile exactly as the name row's.
          const k = bylineH / row.px;
          const rowW = row.bmp.width * k;
          c.drawImage(row.bmp, (w - rowW) / 2, y - row.pad * k, rowW, row.bmp.height * k);
        } else {
          // No offscreen canvas to pre-render into (jsdom): the direct text
          // degrade. Same compromise, on the device brand.md gates hardest:
          // "by" in muted den ink (#9C9186, the styleguide's on-ink byline
          // grey), "Codefox" at 600 in THE orange #E9843A (core.json
          // machine.accent — the byline is its one sanctioned use). Drawn
          // left-aligned because the two halves carry different colours;
          // textAlign is restored for the status block.
          const match = /^(by\s+)(.*)$/i.exec(opts.byline);
          const prefix = match ? match[1] : "";
          const attributed = match ? match[2] : opts.byline;
          const size = Math.round(bylineH);
          const mid = y + bylineH / 2;
          c.textAlign = "left";
          c.font = "400 " + size + "px " + DISPLAY_STACK;
          const byW = c.measureText(prefix).width;
          c.font = "600 " + size + "px " + DISPLAY_STACK;
          const left = w / 2 - (byW + c.measureText(attributed).width) / 2;
          // The orange is the one sanctioned device for OUR word; operator
          // text takes the tile's own ink instead (same rule as the app's
          // Byline).
          c.fillStyle = attributed === "Codefox" ? "#E9843A" : "#F3EEE2";
          c.fillText(attributed, left + byW, mid);
          c.font = "400 " + size + "px " + DISPLAY_STACK;
          c.fillStyle = "#9C9186";
          c.fillText(prefix, left, mid);
          c.textAlign = "center";
        }
      }
    };

    /** One frame of a running beat. Everything here composites full-bleed. */
    const drawBeat = (c: CanvasRenderingContext2D, nowMs: number): void => {
      const w = opts.width;
      const h = opts.height;
      const card = cards[beat.cur];
      const el = nowMs - beat.t0;

      if (beat.mode === "hold") {
        // The end card is a shipped-asset render — the only thing the tile is
        // allowed to REST on. Not yet decoded, and the idle card stands in.
        if (card) c.drawImage(card, 0, 0, w, h);
        else drawIdle(c, nowMs);
        return;
      }

      if (beat.mode === "return" && !beat.reverse) {
        // The designed crossfade: the live idle underneath, the end card
        // dissolving off the top over FADE_MS, started at the phase where
        // the baked card and the live pulse agree (msToGlowMatch).
        drawIdle(c, nowMs);
        if (card) {
          c.globalAlpha = clamp01(1 - el / FADE_MS);
          c.drawImage(card, 0, 0, w, h);
          c.globalAlpha = 1;
        }
        return;
      }

      const v = beat.mode === "return" ? backs[beat.cur] : clips[beat.cur];
      if (!v) {
        drawIdle(c, nowMs);
        return;
      }
      const left = beat.clipMs - el;
      if (beat.mode === "morph") {
        // Under the clip for its first 400 ms: the live idle, so the handover
        // from the breathing card is a dissolve and not a cut. A clip with no
        // frame yet (readyState < HAVE_CURRENT_DATA) keeps the idle underneath
        // throughout — a slow decode must never black the tile out.
        const fadeIn = el < BLEND_MS;
        if (fadeIn || v.readyState < 2) drawIdle(c, nowMs);
        else drawGround(c);
        c.globalAlpha = fadeIn ? clamp01(el / BLEND_MS) : 1;
        c.drawImage(v, 0, 0, w, h);
        c.globalAlpha = 1;
        // Over the clip for its last 400 ms: the canon end card, so wherever
        // the generated frames drifted, the beat lands on a shipped asset.
        if (card && left < BLEND_MS) {
          c.globalAlpha = clamp01((BLEND_MS - left) / BLEND_MS);
          c.drawImage(card, 0, 0, w, h);
          c.globalAlpha = 1;
        }
        return;
      }
      // Reverse return — the mirror image: the end card underneath at the
      // start, and the clip fading off the live idle at the end.
      const fadeOut = left < BLEND_MS;
      if (fadeOut || v.readyState < 2) drawIdle(c, nowMs);
      else if (el < BLEND_MS && card) c.drawImage(card, 0, 0, w, h);
      else drawGround(c);
      c.globalAlpha = fadeOut ? clamp01(left / BLEND_MS) : el < BLEND_MS ? clamp01(el / BLEND_MS) : 1;
      c.drawImage(v, 0, 0, w, h);
      c.globalAlpha = 1;
    };

    const draw = (nowMs: number): void => {
      drawTicks = Math.min(Number.MAX_SAFE_INTEGER, drawTicks + 1);
      // The first painted frame is the earliest proof the join is past the
      // green room, and it is where the hero clip starts buffering (primeHero).
      if (!primed) primeHero();
      if (!ctx) return; // jsdom, or a context loss — captureStream still runs
      const c = ctx;
      const w = opts.width;
      const h = opts.height;
      // Set here rather than per-branch: the status block below centres on it
      // too, and the first frame of a session can be a beat frame.
      c.textAlign = "center";

      // Step first, THEN paint what the step left us in — the step is what
      // ends a beat, and the frame it ends on is an idle frame.
      if (beat.mode !== "idle") {
        try {
          stepBeat(nowMs);
        } catch {
          c.globalAlpha = 1;
          failBeats();
        }
      }
      if (beat.mode === "idle") {
        drawIdle(c, nowMs);
      } else {
        try {
          drawBeat(c, nowMs);
        } catch {
          // Anything at all in the beat path (an undecodable frame, a dead
          // element) ends the flourish and repaints the resting tile.
          c.globalAlpha = 1;
          failBeats();
          drawIdle(c, nowMs);
        }
      }

      // The status block runs UNCONDITIONALLY, over whatever the frame was:
      // "recording" is not a decoration that a flourish may hide.
      c.textBaseline = "alphabetic";
      const rec = statusLine(nowMs);
      if (rec) {
        // Font FIRST: the dot is positioned off measureText, which measures
        // with whatever font is current — measuring before setting it placed
        // the dot clipping into the "R".
        c.font = "500 20px " + BODY_STACK;
        // Recording dot pulses on a ~1s cycle — semantic.danger #C0362C →
        // rgb(192,54,44) (core.json; danger doubles as recording-red).
        c.fillStyle = "rgba(192,54,44," + (0.35 + 0.65 * (0.5 + 0.5 * Math.sin((nowMs / 1000) * 6))).toFixed(3) + ")";
        c.beginPath();
        c.arc(w / 2 - c.measureText(rec).width / 2 - 16, h - 58, 6, 0, Math.PI * 2);
        c.fill();
        c.fillStyle = "#F3EEE2";
        c.fillText(rec, w / 2, h - 51);
      } else {
        c.fillStyle = "rgba(243,238,226,0.75)";
        c.font = "500 18px " + BODY_STACK;
        c.fillText("Taking notes · not recording", w / 2, h - 51);
      }
      c.fillStyle = "rgba(243,238,226,0.45)";
      c.font = "400 14px " + BODY_STACK;
      c.fillText(opts.helpHint, w / 2, h - 22);
    };

    // ---- The idle frame rate -----------------------------------------------
    // ONE timer at `fps`; each tick decides whether to paint. A busy tile
    // paints every tick and restarts the count; a resting one paints every
    // `idleStride`-th tick. Counted in ticks rather than compared timestamps,
    // so the cadence is exact on any clock and a stride of 1 is the old loop.
    //
    // Busy is: a pending repaint (a new track, a row or face that landed, a
    // recording change, a beat that died outside draw); recording (the REC
    // clock and its dot are full-rate motion); and any beat or presentation,
    // scheduled or running. Skipping can never delay the engine: a beat
    // STARTS on its own timer (startBeat, off msToGlowMatch), and stepBeat
    // runs only from draw while `beat.mode` is not idle, which is busy, so
    // every one of its transitions lands on the same tick it always did.
    const idleStride =
      typeof opts.idleFps === "number" && opts.idleFps > 0 && opts.idleFps < opts.fps
        ? Math.max(1, Math.round(opts.fps / opts.idleFps))
        : 1;
    let idleTicks = 0;
    const onTick = (nowMs: number): void => {
      const busy = repaint || state.recording || beat.pending || beat.mode !== "idle";
      if (!busy && ++idleTicks < idleStride) return;
      idleTicks = 0;
      draw(nowMs);
      // Cleared AFTER the paint: anything draw() itself flags (a beat ending
      // inside stepBeat) is already on the frame it just painted.
      repaint = false;
    };

    const ensureCanvas = (): HTMLCanvasElement => {
      if (canvas) return canvas;
      canvas = document.createElement("canvas");
      // Teams' signed-in client asks for an EXACT 1280x720 camera and never
      // sends a track that doesn't meet it (Acme: gUM "ok", no
      // sender ever). The tile is laid out at opts.width x opts.height, so it
      // is drawn at that size and rasterised `pixelScale` times larger.
      const k = pixelScale;
      canvas.width = opts.width * k;
      canvas.height = opts.height * k;
      ctx = canvas.getContext("2d");
      if (ctx && k !== 1) ctx.scale(k, k);
      // The tile's own faces register HERE — the first video request, which is
      // also what the early return above makes happen exactly once (see
      // registerTileFaces for why not at install).
      registerTileFaces();
      // A row that never decodes must not blank the identity zone — its slot
      // stays null and drawIdle falls through to that row's own degrade.
      const loadRow = (url: string | null, set: (img: HTMLImageElement | null) => void): void => {
        if (!url) return;
        const img = new Image();
        img.onload = () => {
          set(img);
          repaint = true;
        };
        img.onerror = () => set(null);
        img.src = url;
      };
      loadRow(opts.logoDataUrl, (img) => {
        logo = img;
      });
      loadRow(opts.headDataUrl, (img) => {
        head = img;
      });
      loadRow(opts.wordmarkDataUrl, (img) => {
        name = img;
      });
      loadRow(opts.bylineDataUrl, (img) => {
        byline = img;
      });
      if (!beat.disabled) {
        try {
          for (let i = 0; i < beats.length; i++) {
            const b = beats[i];
            // ASSIGNED by index, not pushed: the library owns slots 0…N-1 of the
            // shared space for the life of the page, so a presentation
            // registered before the first getUserMedia (which is where this
            // runs) cannot displace one. See `shows`.
            clips[i] = makeClip(b.clipUrl, failBeats);
            backs[i] = b.reverseClipUrl ? makeClip(b.reverseClipUrl, failBeats) : null;
            cards[i] = null;
            const card = new Image();
            card.crossOrigin = "anonymous"; // same contract as the clips, same reason
            card.onload = () => {
              cards[i] = card;
            };
            // No canon end card means no legal resting frame for the beat.
            card.onerror = failBeats;
            card.src = b.endCardUrl;
          }
        } catch {
          // No <video> in this page (or event wiring refused): beats off, and
          // the camera path below is untouched.
          failBeats();
        }
        if (opts.stingEverySec > 0) {
          setInterval(() => {
            // Returns false (and does nothing) while a beat is running: a
            // missed sting is dropped, never queued behind the current one.
            fireBeat("sting");
          }, opts.stingEverySec * 1000);
        }
      }
      // setInterval, NOT requestAnimationFrame: caps the cost at `fps` exactly,
      // and exists in jsdom (rAF doesn't without pretendToBeVisual). Whether a
      // tick actually paints is onTick's call.
      setInterval(() => onTick(Date.now()), Math.max(16, Math.floor(1000 / opts.fps)));
      return canvas;
    };

    const syntheticDeviceId = "codefox-camera";
    const syntheticGroupId = "codefox";

    const requestsSyntheticDevice = (value: unknown): boolean => {
      const includesSynthetic = (candidate: unknown): boolean =>
        candidate === syntheticDeviceId ||
        (Array.isArray(candidate) && candidate.includes(syntheticDeviceId));
      if (includesSynthetic(value)) return true;
      if (!value || typeof value !== "object") return false;
      const constrained = value as { exact?: unknown; ideal?: unknown };
      if (constrained.exact !== undefined) {
        return includesSynthetic(constrained.exact);
      }
      return includesSynthetic(constrained.ideal);
    };

    // Every platform, Meet included: a client that checks the track against
    // the camera it picked from enumerateDevices(), or re-applies that id,
    // otherwise sees a different device (or an OverconstrainedError) and
    // treats the camera as failed, so the bot joined Meet with it off.
    const alignSyntheticTrackIdentity = (track: MediaStreamTrack): void => {
      if (syntheticTracks.has(track)) return;
      syntheticTracks.add(track);
      // Best effort: a track missing any of these keeps its native identity
      // rather than costing the bot its camera.
      if (
        typeof track.applyConstraints !== "function" ||
        typeof track.getSettings !== "function" ||
        typeof track.getCapabilities !== "function" ||
        typeof track.clone !== "function"
      ) {
        return;
      }
      try {
        const id = track.id.slice(0, 8);
        track.addEventListener("ended", () => note(`track ${id} ended`));
        track.addEventListener("mute", () => note(`track ${id} mute`));
        track.addEventListener("unmute", () => note(`track ${id} unmute`));
        const nativeStop = track.stop.bind(track);
        Object.defineProperty(track, "stop", {
          configurable: true,
          value: (): void => {
            note(`track ${id} stop()`);
            nativeStop();
          },
        });
      } catch {
        /* diagnostic only */
      }
      const nativeApplyConstraints = track.applyConstraints.bind(track);
      const nativeGetSettings = track.getSettings.bind(track);
      const nativeGetCapabilities = track.getCapabilities.bind(track);
      const nativeClone = track.clone.bind(track);

      // Chromium gives canvas-capture tracks its own opaque source id. Teams
      // later reapplies the id it selected from enumerateDevices(), and the
      // native track correctly rejects that mismatch as overconstrained. This
      // track is the advertised synthetic source, so expose that same identity
      // and remove only its redundant post-selection constraint. Every other
      // constraint still goes through Chromium unchanged.
      Object.defineProperties(track, {
        applyConstraints: {
          configurable: true,
          value: (constraints?: MediaTrackConstraints): Promise<void> => {
            if (!constraints) return nativeApplyConstraints();
            let changed = false;
            const compatible = { ...constraints };
            if (requestsSyntheticDevice(compatible.deviceId)) {
              delete compatible.deviceId;
              changed = true;
            }
            if (Array.isArray(compatible.advanced)) {
              compatible.advanced = compatible.advanced.map((entry) => {
                if (!requestsSyntheticDevice(entry.deviceId)) return entry;
                const next = { ...entry };
                delete next.deviceId;
                changed = true;
                return next;
              });
            }
            note(`applyConstraints ${brief(constraints)}${changed ? " (deviceId dropped)" : ""}`);
            return nativeApplyConstraints(changed ? compatible : constraints).then(
              (v) => {
                note("applyConstraints ok");
                return v;
              },
              (e: unknown) => {
                const err = e as { name?: string; constraint?: string; message?: string };
                note(`applyConstraints err ${err?.name} ${err?.constraint ?? ""} ${err?.message ?? ""}`);
                throw e;
              },
            );
          },
        },
        getSettings: {
          configurable: true,
          value: (): MediaTrackSettings => ({
            ...nativeGetSettings(),
            deviceId: syntheticDeviceId,
            groupId: syntheticGroupId,
          }),
        },
        getCapabilities: {
          configurable: true,
          value: (): MediaTrackCapabilities => ({
            ...nativeGetCapabilities(),
            deviceId: syntheticDeviceId,
            groupId: syntheticGroupId,
          }),
        },
        clone: {
          configurable: true,
          value: (): MediaStreamTrack => {
            const cloned = nativeClone();
            alignSyntheticTrackIdentity(cloned);
            return cloned;
          },
        },
      });
    };

    const alignSyntheticStream = (stream: MediaStream): MediaStream => {
      if (syntheticStreams.has(stream)) return stream;
      syntheticStreams.add(stream);
      for (const track of stream.getVideoTracks()) {
        alignSyntheticTrackIdentity(track);
      }
      if (typeof stream.clone !== "function") return stream;
      const nativeClone = stream.clone.bind(stream);
      Object.defineProperty(stream, "clone", {
        configurable: true,
        value: (): MediaStream => alignSyntheticStream(nativeClone()),
      });
      return stream;
    };

    // A FRESH stream per request, never cached: Meet stops its green-room
    // preview track before joining, and a stopped MediaStreamTrack is
    // permanently `ended` — a cached stream would serve that dead track to
    // every later request and the tile would go black exactly at join.
    const cameraStream = (): MediaStream => {
      const stream = ensureCanvas().captureStream(opts.fps);
      // A fresh track carries no frame until the canvas is next painted, so a
      // resting tile must not make it wait a stride for its first one.
      repaint = true;
      const tracks = stream.getVideoTracks();
      for (let i = 0; i < tracks.length; i++) {
        alignSyntheticTrackIdentity(tracks[i]);
      }
      streamsCreated = Math.min(Number.MAX_SAFE_INTEGER, streamsCreated + 1);
      tracksCreated = Math.min(
        Number.MAX_SAFE_INTEGER,
        tracksCreated + tracks.length,
      );
      for (let i = 0; i < tracks.length; i++) recentTracks.push(tracks[i]);
      if (recentTracks.length > 64) {
        recentTracks.splice(0, recentTracks.length - 64);
      }
      return alignSyntheticStream(stream);
    };

    // A silent stand-in for a microphone the box does not have. Never throws:
    // if the audio context is unavailable the stream is simply video-only.
    const silentAudioTracks = (): MediaStreamTrack[] => {
      try {
        const Ctx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (!Ctx) return [];
        const dest = new Ctx().createMediaStreamDestination();
        return dest.stream.getAudioTracks();
      } catch {
        return [];
      }
    };

    const tracedGetUserMedia = async (
      c?: MediaStreamConstraints,
    ): Promise<MediaStream> => {
      // Audio-only requests are entirely the real gUM's business — success,
      // failure, and error types all pass through untouched.
      if (!c || !c.video) return realGum(c);
      videoRequests = Math.min(Number.MAX_SAFE_INTEGER, videoRequests + 1);
      let video: MediaStreamTrack[] = [];
      try {
        video = cameraStream().getVideoTracks();
      } catch {
        videoFailures = Math.min(Number.MAX_SAFE_INTEGER, videoFailures + 1);
        // The canvas path broke. NEVER fall back to the real getUserMedia for
        // video — on a box with a physical webcam (local or self-hosted runs)
        // that would broadcast the actual camera into the meeting. Rejecting
        // like a missing camera is the safe degrade: Meet shows the avatar
        // tile and the join carries on. This also covers requests for our
        // synthetic "codefox-camera" deviceId — they reject here as an
        // ordinary camera failure instead of reaching the real gUM as an
        // unsatisfiable constraint (OverconstrainedError).
        throw new DOMException("Codefox virtual camera unavailable", "NotFoundError");
      }
      if (!c.audio) {
        videoSuccesses = Math.min(Number.MAX_SAFE_INTEGER, videoSuccesses + 1);
        return alignSyntheticStream(new MediaStream(video));
      }
      let audio: MediaStream;
      try {
        audio = await realGum({ audio: c.audio });
      } catch {
        // No microphone on the box: keep the camera. Every platform's client
        // now asks for both in ONE request (Meet too), and
        // failing the pair cost the bot its tile on every call.
        videoSuccesses = Math.min(Number.MAX_SAFE_INTEGER, videoSuccesses + 1);
        // Meet judges the pair as one request: a stream that lacks the audio
        // track it asked for reads as a failed device and drops the camera
        // too, so hand back a silent track in the missing microphone's place.
        return alignSyntheticStream(
          new MediaStream([
            ...(opts.teamsCompatibility ? [] : silentAudioTracks()),
            ...video,
          ]),
        );
      }
      videoSuccesses = Math.min(Number.MAX_SAFE_INTEGER, videoSuccesses + 1);
      return alignSyntheticStream(
        new MediaStream([...audio.getAudioTracks(), ...video]),
      );
    };
    const virtualGetUserMedia = async (
      c?: MediaStreamConstraints,
    ): Promise<MediaStream> => {
      note(`gum ${brief(c)}`);
      try {
        const stream = await tracedGetUserMedia(c);
        note(`gum ok video=${stream.getVideoTracks().length} audio=${stream.getAudioTracks().length}`);
        return stream;
      } catch (e) {
        const err = e as { name?: string; message?: string };
        note(`gum err ${err?.name} ${err?.message ?? ""}`);
        throw e;
      }
    };
    md.getUserMedia = virtualGetUserMedia;
    // Meet may call MediaDevices.prototype.getUserMedia directly (captured or
    // .call()ed), which an instance-only patch never sees: patch both.
    try {
      const proto = Object.getPrototypeOf(md) as { getUserMedia?: unknown } | null;
      if (proto && typeof proto.getUserMedia === "function") {
        Object.defineProperty(proto, "getUserMedia", {
          configurable: true,
          writable: true,
          value: virtualGetUserMedia,
        });
      }
    } catch {
      /* instance patch above still stands */
    }

    if (realEnumerate) {
      md.enumerateDevices = async (): Promise<MediaDeviceInfo[]> => {
        enumerateCalls = Math.min(Number.MAX_SAFE_INTEGER, enumerateCalls + 1);
        const real = await realEnumerate().catch(() => [] as MediaDeviceInfo[]);
        const cam = {
          deviceId: syntheticDeviceId,
          groupId: syntheticGroupId,
          kind: "videoinput" as MediaDeviceKind,
          label: "Codefox Camera",
          // Enumerated cameras are InputDeviceInfo, and Meet may probe
          // capabilities while building its device picker — a missing method
          // would throw inside MEET's code, where no fallback of ours runs.
          getCapabilities(): unknown {
            return {
              deviceId: syntheticDeviceId,
              groupId: syntheticGroupId,
              width: { max: opts.width * pixelScale },
              height: { max: opts.height * pixelScale },
              frameRate: { max: 15 },
              facingMode: [],
            };
          },
          toJSON(): unknown {
            return { deviceId: syntheticDeviceId, groupId: syntheticGroupId, kind: "videoinput", label: "Codefox Camera" };
          },
        } as unknown as MediaDeviceInfo;
        const listed = [...real.filter((d) => d.kind !== "videoinput"), cam];
        note(`enumerate ${listed.map((d) => d.kind).join(",")}`);
        return listed;
      };
    }

    if (opts.teamsCompatibility) {
      // Where a video track does (or does not) reach a sender.
      try {
        const pcProto = RTCPeerConnection.prototype as unknown as Record<string, unknown>;
        const hook = (
          proto: Record<string, unknown>,
          name: string,
          describe: (args: unknown[]) => string,
        ): void => {
          const native = proto[name];
          if (typeof native !== "function") return;
          Object.defineProperty(proto, name, {
            configurable: true,
            writable: true,
            value: function (this: unknown, ...args: unknown[]) {
              note(`${name} ${describe(args)}`);
              try {
                const out = (native as (...a: unknown[]) => unknown).apply(this, args);
                if (out && typeof (out as Promise<unknown>).then === "function") {
                  (out as Promise<unknown>).catch((e: { name?: string; message?: string }) =>
                    note(`${name} err ${e?.name} ${e?.message ?? ""}`),
                  );
                }
                return out;
              } catch (e) {
                const err = e as { name?: string; message?: string };
                note(`${name} threw ${err?.name} ${err?.message ?? ""}`);
                throw e;
              }
            },
          });
        };
        const trackLabel = (t: unknown): string => {
          const track = t as MediaStreamTrack | null;
          if (!track || typeof track !== "object" || !("kind" in track)) return brief(t);
          return `${track.kind}:${track.readyState}${syntheticTracks.has(track) ? ":synthetic" : ""}`;
        };
        hook(pcProto, "addTrack", (a) => trackLabel(a[0]));
        hook(pcProto, "removeTrack", () => "");
        hook(pcProto, "addTransceiver", (a) => `${trackLabel(a[0])} ${brief(a[1])}`);
        hook(RTCRtpSender.prototype as unknown as Record<string, unknown>, "replaceTrack", (a) =>
          trackLabel(a[0]),
        );
        hook(RTCRtpSender.prototype as unknown as Record<string, unknown>, "setParameters", (a) =>
          brief((a[0] as { encodings?: unknown })?.encodings),
        );
        hook(RTCRtpTransceiver.prototype as unknown as Record<string, unknown>, "setDirection", (a) =>
          brief(a[0]),
        );
      } catch {
        /* diagnostic only */
      }
      const root = window as unknown as {
        RTCPeerConnection?: typeof RTCPeerConnection;
        webkitRTCPeerConnection?: typeof RTCPeerConnection;
      };
      const proxies = new Map<
        typeof RTCPeerConnection,
        typeof RTCPeerConnection
      >();
      for (const name of [
        "RTCPeerConnection",
        "webkitRTCPeerConnection",
      ] as const) {
        const NativePeerConnection = root[name];
        if (typeof NativePeerConnection !== "function") continue;
        let ProxyConstructor = proxies.get(NativePeerConnection);
        if (!ProxyConstructor) {
          ProxyConstructor = new Proxy(NativePeerConnection, {
            construct(target, args, newTarget) {
              const pc = Reflect.construct(
                target,
                args,
                newTarget,
              ) as RTCPeerConnection;
              if (peerConnections.size < 64) peerConnections.add(pc);
              return pc;
            },
          });
          proxies.set(NativePeerConnection, ProxyConstructor);
        }
        try {
          root[name] = ProxyConstructor;
        } catch {
          /* the other constructor name may still be writable */
        }
      }
    }

    (window as unknown as Record<string, unknown>).__cfxCamera = {
      verify(): boolean {
        verifyCalls = Math.min(Number.MAX_SAFE_INTEGER, verifyCalls + 1);
        if (md.getUserMedia !== virtualGetUserMedia) return false;
        let stream: MediaStream | null = null;
        try {
          stream = cameraStream();
          const tracks = stream.getVideoTracks();
          const live =
            tracks.length > 0 &&
            tracks.every(
              (track) => track.kind === "video" && track.readyState !== "ended",
            );
          if (live) {
            verifySuccesses = Math.min(
              Number.MAX_SAFE_INTEGER,
              verifySuccesses + 1,
            );
          }
          return live;
        } catch {
          return false;
        } finally {
          for (const track of stream?.getTracks() ?? []) {
            try {
              track.stop();
            } catch {
              /* a stopped smoke-test track is what we wanted */
            }
          }
        }
      },
      diagnostics(): VirtualCameraDiagnostics {
        let liveTracks = 0;
        let endedTracks = 0;
        for (let i = 0; i < recentTracks.length; i++) {
          if (recentTracks[i].readyState === "ended") endedTracks += 1;
          else liveTracks += 1;
        }
        return {
          version: 1,
          patchInstalled: md.getUserMedia === virtualGetUserMedia,
          canvasReady: canvas !== null,
          contextReady: ctx !== null,
          videoRequests,
          videoSuccesses,
          videoFailures,
          verifyCalls,
          verifySuccesses,
          streamsCreated,
          tracksCreated,
          liveTracks,
          endedTracks,
          enumerateCalls,
          drawTicks,
        };
      },
      /** The trace plus every live connection's transceivers, as text. */
      deepDiagnostics(): unknown {
        const pcs: unknown[] = [];
        for (const pc of peerConnections) {
          try {
            pcs.push({
              state: `${pc.connectionState}/${pc.signalingState}`,
              transceivers: pc.getTransceivers().map((t) => ({
                mid: t.mid,
                dir: `${t.direction}/${t.currentDirection}`,
                recv: t.receiver.track?.kind,
                send: t.sender.track
                  ? `${t.sender.track.kind}:${t.sender.track.readyState}:${t.sender.track.enabled ? "on" : "off"}${t.sender.track.muted ? ":muted" : ""}${syntheticTracks.has(t.sender.track) ? ":synthetic" : ""}`
                  : null,
              })),
            });
          } catch {
            pcs.push({ error: true });
          }
        }
        let frames = 0;
        try {
          frames = window.frames.length;
        } catch {
          /* diagnostic only */
        }
        return { trace: trace.slice(), pcs, frames, recentTracks: recentTracks.map((t) => `${t.readyState}${t.muted ? ":muted" : ""}`) };
      },
      async senderDiagnostics(): Promise<VirtualCameraSenderDiagnostics> {
        const bounded = (value: unknown): number =>
          typeof value === "number" && Number.isFinite(value)
            ? Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, value))
            : 0;
        const result: VirtualCameraSenderDiagnostics = {
          h264ReceiverCodecs: 0,
          peerConnectionsSeen: peerConnections.size,
          peerConnectionsCurrent: 0,
          videoSendersCurrent: 0,
          syntheticVideoSendersCurrent: 0,
          liveSyntheticVideoSendersCurrent: 0,
          outboundVideoReports: 0,
          outboundVideoBytesSent: 0,
          outboundVideoPacketsSent: 0,
          outboundVideoFramesEncoded: 0,
          outboundVideoFramesSent: 0,
          senderStatsErrors,
        };
        try {
          const codecs = RTCRtpReceiver.getCapabilities?.("video")?.codecs ?? [];
          result.h264ReceiverCodecs = codecs.filter(
            (codec) => codec.mimeType.toLowerCase() === "video/h264",
          ).length;
        } catch {
          /* codec capability is diagnostic only */
        }
        for (const pc of peerConnections) {
          if (pc.connectionState === "closed" || pc.connectionState === "failed") {
            continue;
          }
          result.peerConnectionsCurrent += 1;
          try {
            for (const sender of pc.getSenders()) {
              const track = sender.track;
              if (track?.kind !== "video") continue;
              result.videoSendersCurrent += 1;
              if (!syntheticTracks.has(track)) continue;
              result.syntheticVideoSendersCurrent += 1;
              if (track.readyState === "live" && track.enabled && !track.muted) {
                result.liveSyntheticVideoSendersCurrent += 1;
              }
            }
            const stats = await pc.getStats();
            stats.forEach((entry) => {
              const row = entry as RTCOutboundRtpStreamStats & {
                kind?: string;
                mediaType?: string;
                framesSent?: number;
                isRemote?: boolean;
              };
              if (
                row.type !== "outbound-rtp" ||
                row.isRemote === true ||
                (row.kind !== "video" && row.mediaType !== "video")
              ) {
                return;
              }
              result.outboundVideoReports += 1;
              result.outboundVideoBytesSent += bounded(row.bytesSent);
              result.outboundVideoPacketsSent += bounded(row.packetsSent);
              result.outboundVideoFramesEncoded += bounded(row.framesEncoded);
              result.outboundVideoFramesSent += bounded(row.framesSent);
            });
          } catch {
            senderStatsErrors = Math.min(
              Number.MAX_SAFE_INTEGER,
              senderStatsErrors + 1,
            );
            result.senderStatsErrors = senderStatsErrors;
          }
        }
        return result;
      },
      setState(next: { recording?: boolean }): void {
        if (typeof next.recording === "boolean" && next.recording !== state.recording) {
          state.recording = next.recording;
          state.recStartedAt = next.recording ? Date.now() : 0;
          repaint = true; // the status block changed words; show it now
        }
      },
      statusLine,
      beat: fireBeat,
      register: registerShow,
      present: presentShow,
    };
  } catch {
    // Injection is best-effort: any throw leaves the page exactly as it was.
  }
}

/**
 * The init-script SOURCE, built by serializing the page function ourselves.
 *
 * Not `addInitScript(fn, arg)`: the prod runtime is tsx, whose esbuild
 * transform (keepNames) wraps inner named functions in `__name(...)` helper
 * calls that live in MODULE scope — exactly what `fn.toString()` serialization
 * drops. Inside the page that's a ReferenceError which the function's own
 * catch swallows, i.e. the feature silently no-ops in production while every
 * unit test (no tsx transform) passes. The prelude shims `__name` so the
 * serialized source is self-contained under any transform, and the unit tests
 * eval THIS string — the real injection path — not the function object.
 */
export function cameraInitScript(opts: CameraPageOpts): string {
  return `(() => {
  var __name = (fn) => fn; // esbuild keepNames shim: unused when not transformed
  (${setupVirtualCamera.toString()})(${JSON.stringify(opts)});
})();`;
}

/**
 * Ground truth from the page itself: is the virtual camera live in THIS page?
 * The Meet green room checks this before clicking "Turn on camera" — with no
 * init script running, the camera toggle would drive the REAL getUserMedia,
 * and a box with a physical webcam would broadcast it. Per-page by
 * construction (no shared flag to race across concurrent meetings), and it
 * proves the script actually EXECUTED, not merely that addInitScript
 * registered it. False on any failure — the camera then stays off.
 */
export async function pageHasVirtualCamera(page: Page): Promise<boolean> {
  return page
    .evaluate(() =>
      Boolean(
        (
          window as unknown as {
            __cfxCamera?: { verify?: () => boolean };
          }
        ).__cfxCamera?.verify?.(),
      ),
    )
    .catch(() => false);
}

/** Numeric/boolean-only virtual-camera health for controlled live diagnostics. */
export async function readVirtualCameraDiagnostics(
  page: Page,
): Promise<VirtualCameraDiagnostics | null> {
  return page
    .evaluate(() => {
      const camera = (
        window as unknown as {
          __cfxCamera?: { diagnostics?: () => VirtualCameraDiagnostics };
        }
      ).__cfxCamera;
      return camera?.diagnostics?.() ?? null;
    })
    .catch(() => null);
}

/** The camera's event trace and transceivers, for a camera that won't publish. */
export async function readVirtualCameraDeepDiagnostics(page: Page): Promise<unknown> {
  return page
    .evaluate(() => {
      const camera = (
        window as unknown as { __cfxCamera?: { deepDiagnostics?: () => unknown } }
      ).__cfxCamera;
      return camera?.deepDiagnostics?.() ?? null;
    })
    .catch(() => null);
}

/** Numeric-only sender/encoder health from the Teams camera page. */
export async function readVirtualCameraSenderDiagnostics(
  page: Page,
): Promise<VirtualCameraSenderDiagnostics | null> {
  return page
    .evaluate(async () => {
      const camera = (
        window as unknown as {
          __cfxCamera?: {
            senderDiagnostics?: () => Promise<VirtualCameraSenderDiagnostics>;
          };
        }
      ).__cfxCamera;
      return (await camera?.senderDiagnostics?.()) ?? null;
    })
    .catch(() => null);
}

/**
 * The manifest is a declaration rather than a filename convention because the
 * library is not uniform: the liveness beat rests on the ARCTIC card (it never
 * becomes Codefox) and holds for 0 ms, and only some clips may be played
 * backwards — facts about a clip that its name cannot carry. Its name, the
 * names it may point at, and how those are served all live in beatAssets.ts,
 * so what the installer INJECTS and what the service ANSWERS cannot drift.
 */
/** Every field a manifest entry may carry — anything else is a schema mismatch. */
const BEAT_FIELDS = new Set(["clip", "reverse", "endCard", "holdMs", "hero"]);

/** A JSON object, as opposed to null, an array or a primitive. */
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * The motion library, read from `beats.json` in the beats dir. Each entry
 * declares its own clip, optional reverse leg, the shipped card it rests on,
 * how long it holds there, and whether it is the join beat:
 *
 *   { "beats": [ { "clip": "walk-in.webm", "endCard": "codefox-card.png",
 *                  "holdMs": 2000, "hero": true },
 *                { "clip": "particle-morph.webm",
 *                  "reverse": "particle-morph-reverse.webm", … } ] }
 *
 * The manifest is DATA, so it is validated like input from outside: anything
 * unreadable, unparseable or not of that shape → `[]`, and a single bad entry
 * is dropped (loudly) rather than taken on trust or allowed to throw. `[]` is
 * the engine's "beats off" — a tile identical to the one before beats existed.
 *
 * `origin` is where a Meet page fetches the assets from (config.selfOrigin).
 * Teams instead gets the same files as MIME-correct data URLs so its meeting
 * page never makes a loopback media request.
 */
function buildCameraBeats(
  beatsDir: string,
  cardsDir: string,
  origin: string,
  inlineAssets = false,
): CameraBeat[] {
  let raw: string;
  try {
    raw = readFileSync(join(beatsDir, BEAT_MANIFEST), "utf8");
  } catch {
    // No dir at all is the normal state of a checkout without the clips; a
    // beats dir with no manifest in it is a shipping mistake worth saying.
    if (existsSync(beatsDir)) {
      console.warn(`[camera] no readable ${BEAT_MANIFEST} in ${beatsDir}: beats off, idle tile only`);
    }
    return [];
  }
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    console.warn(
      `[camera] ${BEAT_MANIFEST} is not valid JSON: beats off, idle tile only:`,
      err instanceof Error ? err.message : err
    );
    return [];
  }
  if (!isRecord(doc) || !Array.isArray(doc.beats)) {
    console.warn(`[camera] ${BEAT_MANIFEST} has no "beats" array: beats off, idle tile only`);
    return [];
  }
  // A name is only ever a basename with the right extension: the service
  // serves nothing else, so a manifest that asks for anything else is asking
  // for a URL that would 404 mid-morph.
  const isName = (v: unknown, exts: readonly string[]): v is string =>
    typeof v === "string" && BEAT_ASSET_NAME.test(v) && exts.includes(extOf(v));
  // Playable means a real, non-empty FILE — a directory called `x.mp4`, a
  // dangling symlink or a 0-byte placeholder would become a beat whose URL 404s
  // mid-morph, which is the same hole the end-card check below closes.
  const playable = (n: string): boolean => {
    try {
      const st = statSync(join(beatsDir, n)); // follows symlinks: a dangling one throws
      return st.isFile() && st.size > 0;
    } catch {
      return false;
    }
  };
  const assetUrl = (name: string, dir: string): string => {
    if (!inlineAssets) return beatAssetUrl(origin, name);
    const contentType = BEAT_CONTENT_TYPE[extOf(name)];
    if (!contentType) throw new Error(`no content type for inline beat asset ${name}`);
    return `data:${contentType};base64,${readFileSync(join(dir, name)).toString("base64")}`;
  };
  const beats: CameraBeat[] = [];
  for (let i = 0; i < doc.beats.length; i++) {
    const e: unknown = doc.beats[i];
    // Dropping one entry keeps the rest of the library alive; the alternative —
    // guessing at what a malformed entry meant — is how a beat ends up resting
    // on the wrong card in front of a meeting.
    const drop = (why: string): void => {
      console.warn(`[camera] ${BEAT_MANIFEST} beat ${i} dropped: ${why}`);
    };
    if (!isRecord(e)) {
      drop("not an object");
      continue;
    }
    const unknownFields = Object.keys(e).filter((k) => !BEAT_FIELDS.has(k));
    if (unknownFields.length > 0) {
      // A field this build doesn't know is a manifest written against a
      // different schema — the entry may well mean something we'd ignore.
      drop(`unknown field(s): ${unknownFields.join(", ")}`);
      continue;
    }
    if (!isName(e.clip, BEAT_CLIP_EXTS)) {
      drop(`clip ${JSON.stringify(e.clip)} is not a plain ${BEAT_CLIP_EXTS_HUMAN} filename`);
      continue;
    }
    if (!playable(e.clip)) {
      drop(`clip ${e.clip} is not a readable, non-empty file in ${beatsDir}`);
      continue;
    }
    // A beat with no shipped card has no legal resting frame (DESIGN.md's motion
    // ruling), and the page would fail-closed on the decode error anyway — so
    // don't start one. Better a plain tile than a flourish that dies mid-morph.
    if (!isName(e.endCard, [BEAT_CARD_EXT])) {
      drop(`endCard ${JSON.stringify(e.endCard)} is not a plain .png filename`);
      continue;
    }
    if (!existsSync(join(cardsDir, e.endCard))) {
      drop(`end card ${e.endCard} is not in ${cardsDir}`);
      continue;
    }
    if (typeof e.holdMs !== "number" || !Number.isFinite(e.holdMs) || e.holdMs < 0) {
      drop(`holdMs ${JSON.stringify(e.holdMs)} is not a non-negative number`);
      continue;
    }
    if (e.hero !== undefined && typeof e.hero !== "boolean") {
      drop(`hero ${JSON.stringify(e.hero)} is not a boolean`);
      continue;
    }
    // The reverse leg is the one field whose loss costs nothing structural: the
    // designed crossfade is every beat's legal return path, so an unusable one
    // degrades to it rather than taking the clip down with it. Injecting the
    // URL anyway would be the harmful option — a <video> that 404s (or that a
    // service worker answers with something else) fires `error`, and the
    // engine's fail-closed disables beats wholesale.
    let reverse: string | undefined;
    if (e.reverse !== undefined) {
      if (isName(e.reverse, BEAT_CLIP_EXTS) && playable(e.reverse)) reverse = e.reverse;
      else {
        console.warn(
          `[camera] ${BEAT_MANIFEST} beat ${i} (${e.clip}): reverse leg ` +
            `${JSON.stringify(e.reverse)} is unusable: returning via the crossfade`
        );
      }
    }
    let hero = e.hero === true;
    if (hero && beats.some((b) => b.hero)) {
      // The engine takes the FIRST hero, so a second one is dead weight; say so
      // and inject what will actually happen rather than what was written.
      console.warn(`[camera] ${BEAT_MANIFEST} declares more than one hero: ${e.clip} demoted`);
      hero = false;
    }
    beats.push({
      clipUrl: assetUrl(e.clip, beatsDir),
      ...(reverse ? { reverseClipUrl: assetUrl(reverse, beatsDir) } : {}),
      endCardUrl: assetUrl(e.endCard, cardsDir),
      holdMs: e.holdMs,
      ...(hero ? { hero: true } : {}),
    });
  }
  if (beats.length === 0) return [];
  // Both halves of the library are load-bearing, and a half-library is a
  // shipping mistake the engine can only paper over — say so at install time,
  // where the manifest is still in hand.
  if (!beats.some((b) => b.hero)) {
    // The join push will ask for a hero and be declined: the tile simply never
    // performs its one scripted moment.
    const manifestPath = join(beatsDir, BEAT_MANIFEST);
    console.warn(`[camera] no hero beat in ${manifestPath}: the join beat has nothing to play`);
  } else if (beats.length === 1) {
    // The engine falls back to replaying the hero rather than going silent, but
    // the intent is rotation — a sting that is always the join beat is a bug in
    // what was shipped, not in the engine.
    console.warn("[camera] only a hero beat is present: every sting will replay the join beat");
  }
  return beats;
}

/**
 * Budget for the reachability probe below. Loopback, one HEAD, in the same
 * process that answers it — a second is already an eternity, and a join must
 * not wait on a cosmetic tile.
 */
const BEAT_PROBE_TIMEOUT_MS = 2000;

/**
 * Before injecting URLs the page will trust, ASK FOR ONE.
 *
 * The whole failure mode this file was rewritten for is a beat asset that does
 * not arrive: the page's only response is to fail closed, and a fail-closed
 * tile is indistinguishable from a healthy one, so production stayed dead for
 * days behind a perfect idle card. The serving path is now ours end to end
 * (Fastify, this process, this container), which makes it cheap to check
 * rather than assume — and a wrong `BOT_SELF_ORIGIN` is exactly the kind of
 * deploy mistake nothing else here would catch.
 *
 * Checks the two things that are new and therefore unproven: that the origin
 * resolves to something serving our route at all, and that it answers with the
 * CORS header the canvas depends on. Never throws; false means "don't inject",
 * and the caller says so loudly.
 */
async function beatAssetsReachable(url: string): Promise<boolean> {
  const why = (reason: string): false => {
    console.warn(`[camera] beat assets are not reachable at ${url} (${reason}): idle tile only`);
    return false;
  };
  try {
    // headers only: the route runs, the body doesn't cross.
    const req = fetch(url, { method: "HEAD" });
    // Bounded by a race rather than an AbortSignal — the loser is a fetch we
    // simply stop waiting for, and one that later rejects must not surface as
    // an unhandled rejection. (A misrouted origin can otherwise hang on
    // connect() for Node's ~2 minutes, with a join waiting on a cosmetic tile.)
    req.catch(() => {});
    const res = await Promise.race([
      req,
      new Promise<never>((_, reject) => {
        const t = setTimeout(
          () => reject(new Error(`no answer in ${BEAT_PROBE_TIMEOUT_MS} ms`)),
          BEAT_PROBE_TIMEOUT_MS
        );
        t.unref?.(); // a probe timer may never hold the process open
      }),
    ]);
    if (!res.ok) return why(`HTTP ${res.status}`);
    // Without this header the <video> (crossOrigin="anonymous") fails to load
    // rather than tainting the canvas — beats off, camera intact, but silent.
    if (!res.headers.get("access-control-allow-origin")) {
      return why("no access-control-allow-origin: a CORS-anonymous <video> would refuse it");
    }
    return true;
  } catch (err) {
    return why(err instanceof Error ? err.message : String(err));
  }
}

/**
 * Node side: register the page script on the context before the MEETING page
 * exists (the persistent context's initial about:blank tab never navigates to
 * Meet), so the meeting page's very first device probe already sees the canvas
 * camera. Never throws — a failure here means the bot joins with the avatar
 * tile, which is exactly yesterday's behaviour.
 *
 * `tileDir` is where scripts/render-tile-cards.mjs writes: the participant
 * stack's three renders, and the endpoint cards the beats rest on. `beatsDir`
 * is optional and additive: without it (or with nothing usable in it) the tile
 * is byte-for-byte the one that shipped before beats existed.
 *
 * On Meet, `assetOrigin` is where THE BROWSER can reach this service
 * (config.selfOrigin — loopback, because Chromium runs beside this process).
 * Teams is the exception: its meeting page blocks that loopback media before a
 * request is made, so its small shipped library is inlined into the page init
 * script. Registering a Playwright route here would still be the Meet bug that
 * was: Meet's service worker gets those requests first.
 *
 * `idleFps` is the resting tile's paint rate (CameraPageOpts.idleFps).
 * Undefined leaves it out of the opts entirely (JSON.stringify drops the key),
 * so the page paints every tick, which is the tile's behaviour before this
 * existed. The page function itself is the same on every platform.
 */
export async function installVirtualCamera(
  context: BrowserContext,
  logoPath: string,
  tileDir?: string,
  beatsDir?: string,
  assetOrigin: string = config.selfOrigin,
  teamsCompatibility = false,
  presentation = false,
  tenant?: { image?: string | null; name?: string | null; product?: string | null; byline?: string },
  idleFps?: number,
): Promise<void> {
  try {
    /**
     * A tenant's own art replaces the shipped participant stack — its picture
     * where the fox head goes, its notetaker name as live text where the
     * ARCTIC MEET render goes.
     *
     * Either half is enough to make the tile theirs — a rename with no
     * picture still may not sit under an ARCTIC MEET render — and the caller
     * decides what counts as a rename (worker/real.ts compares the dispatched
     * name against this box's own BOT_NAME), so an install that renamed itself
     * through env is not mistaken for a tenant.
     *
     * Tenant branding also turns the MOTION off, and that is the point rather
     * than a limitation: every beat morphs the idle lockup into a shipped
     * Arctic end card, so playing one here would flash our brand into their
     * customer's call. A tenant tile is a still tile until there is art to
     * morph it with.
     */
    const tenantArt = tenant?.image || null;
    const tenantName = tenant?.name || null;
    const tenantProduct = tenant?.product || null;
    const tenantBranded = !!(tenantArt || tenantName || tenantProduct);
    // The stack's renders and the endpoint cards share assets/tile, the clips
    // sit in a subdirectory of it — one service route serves both, from those
    // two dirs only (server.ts registers it over the same config values).
    const cardsDir = tileDir || dirname(beatsDir ?? "");
    const inlineBeatAssets = teamsCompatibility;
    let beats: CameraBeat[] = [];
    if (beatsDir && !tenantBranded) {
      try {
        beats = buildCameraBeats(
          beatsDir,
          cardsDir,
          assetOrigin,
          inlineBeatAssets,
        );
      } catch (err) {
        // A malformed origin (Meet) or an unreadable inline asset (the guest
        // platforms) makes the library unusable. Keep the camera, drop only
        // its flourish.
        beats = [];
        const source = inlineBeatAssets
          ? "inline beat library"
          : `beat asset origin ${JSON.stringify(assetOrigin)}`;
        console.warn(
          `[camera] ${source} is unusable: idle tile only:`,
          err instanceof Error ? err.message : err
        );
      }
      // …and the origin parsing is not the same as the origin ANSWERING.
      if (
        !inlineBeatAssets &&
        beats.length > 0 &&
        !(await beatAssetsReachable(beats[0].clipUrl))
      ) {
        beats = [];
      }
    }
    // The stack's three renders, by CONVENTION over the tile dir — the names
    // scripts/render-tile-cards.mjs writes. Unset (or unreadable) → null, and
    // that row degrades on its own inside the page.
    const tileAsset = (file: string): string | null =>
      tileDir ? loadLogoDataUrl(join(tileDir, file)) : null;
    // The tile's two faces, by the same convention under fonts/ — they ride in
    // the opts as base64 so the page can build BufferSource FontFaces (see
    // loadFontB64). Absent files → null, and the tile draws in its fallback
    // stack.
    const tileFont = (file: string): string | null =>
      tileDir ? loadFontB64(join(tileDir, "fonts", file)) : null;
    const tileName = tenantProduct || tenantName || BRAND_NAME;
    const opts: CameraPageOpts = {
      logoDataUrl: tenantArt ?? loadLogoDataUrl(logoPath),
      headDataUrl: tenantArt ?? tileAsset("head-arctic.png"),
      // Null when the name row must fall through to canvas TEXT — the shipped
      // render says ARCTIC MEET, the one thing a renamed notetaker must not
      // show. True for a tenant tile AND for an env white-label that brought no
      // tile art of its own (useShippedWordmark).
      wordmarkDataUrl:
        tenantBranded || !useShippedWordmark(BRAND_NAME, tileDir)
          ? null
          : tileAsset("wordmark-arctic-meet.png"),
      bylineDataUrl: tileAsset("byline-by-codefox.png"),
      // The user-visible product name — every participant reads this off the
      // tile, so it follows the install's brand like the chat text does. A
      // renamed install shows THIS as canvas text (the wordmark render above is
      // suppressed); the head render stays shipped until its own art is mounted.
      //
      // A tenant's picture is their logo, and logos carry the name: under it a
      // name row and a byline only say the same word again (the Acme tile read
      // ACME MEET / Acme meet / Acme). The platform already labels the tile with
      // the bot's name, so a tenant picture stands alone.
      wordmark: tenantArt ? "" : tileName,
      byline: tenantArt ? "" : tileByline(tenant?.byline ?? BRAND_BYLINE, tileName),
      displayFontB64: tileFont("Sora-latin.ttf"),
      bodyFontB64: tileFont("SourceSans3-latin.ttf"),
      // The tenant's own handle when it renamed its workspace, matching the
      // greeting and the help table (handleForBrand).
      helpHint: `"@${handleForBrand(tenantProduct ?? undefined)} help" in chat for commands`,
      // A tenant tile's glow is a soft white, not Arctic's blue (den ink dark,
      // #F3EEE2, at the same breathing alpha). Unset keeps the shipped tile.
      ...(tenantBranded ? { glowRgb: "243,238,226" } : {}),
      width: 640,
      height: 360,
      fps: 15,
      // JSON.stringify drops an undefined key, so an unset rate is not in the
      // injected opts at all and the page paints every tick, as before.
      idleFps,
      beats,
      // No library, no timer — the engine ignores it either way, but an opts
      // blob that says 0 is the honest description of a beatless tile.
      stingEverySec: beats.length > 0 ? config.cameraStingSec : 0,
      // Independent of the library on purpose: a distribution may want the
      // operator-driven primitive with no shipped motion, or the shipped motion
      // with no primitive. Default-off (config.cameraPresentationEnabled).
      presentation,
      teamsCompatibility,
    };
    await context.addInitScript({ content: cameraInitScript(opts) });
  } catch (err) {
    console.warn(
      "[camera] install failed: joining with the avatar tile:",
      err instanceof Error ? err.message : err
    );
  }
}

/**
 * The byline to draw under `name`, or "" when it would only repeat it: a
 * workspace named "Acme meet" attributed to "Acme" says Acme twice in two lines.
 * Compared on the attributed words, case-insensitively, with the "by " dropped.
 */
export function tileByline(byline: string, name: string): string {
  const words = (s: string) => s.toLowerCase().split(/\s+/).filter(Boolean);
  const attributed = words(byline.replace(/^by\s+/i, ""));
  const named = new Set(words(name));
  return attributed.length > 0 && attributed.every((word) => named.has(word)) ? "" : byline;
}

/** Logo file → data: URL for in-page use; null (→ wordmark) when unreadable. */
export function loadLogoDataUrl(path: string): string | null {
  try {
    const mime = path.endsWith(".svg")
      ? "image/svg+xml"
      : path.endsWith(".jpg") || path.endsWith(".jpeg")
        ? "image/jpeg"
        : "image/png";
    return `data:${mime};base64,${readFileSync(path).toString("base64")}`;
  } catch {
    return null;
  }
}

/**
 * Font file → base64, NO data: prefix — the page decodes the bytes itself and
 * builds a BufferSource FontFace (a url(data:) source would be a fetch, and
 * the meeting page's CSP can block fetches). Null when unreadable: the tile
 * then draws in its fallback stack.
 */
function loadFontB64(path: string): string | null {
  try {
    return readFileSync(path).toString("base64");
  } catch {
    return null;
  }
}

/**
 * Push a state CHANGE to the tile (fire on transitions, not on a poll). Never
 * throws: the page may be mid-teardown, or the camera disabled entirely — the
 * tile is cosmetic and must never become the caller's problem.
 */
export async function pushCameraState(page: Page, state: CameraState): Promise<void> {
  await page
    .evaluate((s) => {
      (window as unknown as { __cfxCamera?: { setState(s: unknown): void } }).__cfxCamera?.setState(s);
    }, state)
    .catch(() => {});
}

/**
 * Ask the tile to play a beat. Advisory in every direction: the page decides
 * whether it can (no library, no canvas yet, one already running → it declines,
 * reported as `false`), and like pushCameraState this never throws — a flourish
 * must never become the caller's problem.
 */
export async function pushCameraBeat(page: Page, kind: "join" | "sting"): Promise<boolean> {
  return page
    .evaluate(
      (k) =>
        Boolean(
          (window as unknown as { __cfxCamera?: { beat(k: string): boolean } }).__cfxCamera?.beat(k),
        ),
      kind,
    )
    .catch(() => false);
}

/**
 * Hand the tile a presentation to hold ready. Unlike the beat pushes this
 * REPORTS: registering is the moment the clip starts downloading, and a caller
 * that is about to promise an operator a working preview needs to know the page
 * took it. False for a page that refused it, has no camera shim, or is gone.
 */
export async function pushCameraPresentation(
  page: Page,
  presentation: CameraPresentation,
): Promise<boolean> {
  return page
    .evaluate((p) => {
      const camera = (
        window as unknown as { __cfxCamera?: { register?: (p: unknown) => boolean } }
      ).__cfxCamera;
      return camera?.register?.(p) === true;
    }, presentation)
    .catch(() => false);
}

/**
 * Ask the tile to play a registered presentation NOW.
 *
 * This is the one camera call whose result a human is waiting on, so it reports
 * the page's own answer verbatim rather than swallowing it. A page that cannot
 * be reached at all reads as `unavailable` — the same thing the page says when
 * it has no tile to present on, and the truthful answer either way: nothing is
 * about to appear in that meeting.
 */
export async function pushCameraPresent(page: Page, id: string): Promise<CameraPresentResult> {
  return page
    .evaluate((k) => {
      const camera = (
        window as unknown as { __cfxCamera?: { present?: (k: string) => string } }
      ).__cfxCamera;
      return camera?.present?.(k) ?? "unavailable";
    }, id)
    .then((r) =>
      r === "scheduled" || r === "busy" || r === "unknown" ? r : ("unavailable" as const),
    )
    .catch(() => "unavailable" as const);
}
