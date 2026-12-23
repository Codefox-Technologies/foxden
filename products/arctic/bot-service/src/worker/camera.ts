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
import { BRAND_BYLINE, BRAND_NAME, DEFAULT_BRAND_NAME, handleForBrand } from "../brand.js";

/** Anything else is operator-supplied art. */
const SHIPPED_TILE_DIR = "/app/assets/tile";

/**
 * The shipped render spells ARCTIC MEET, so a renamed install without tile art of its own must not wear it:
 * its name is drawn as text. One that set `BOT_BRAND_TILE_DIR` keeps its own wordmark.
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
 * The bot's participant tile, drawn in the page. The injected script patches getUserMedia: video gets a canvas
 * stream, audio passes through.
 * A failed video path gives no camera (a NotFoundError, the avatar tile), never the real getUserMedia: on a
 * box with a webcam that would broadcast it.
 * `setupVirtualCamera` must stay self-contained, with no imports and no module-scope references: it is
 * serialized into the page, and a closure compiles fine and then throws there. So its colours are copies of
 * @codefox/brand tokens (packages/brand/tokens); each hex names its token, and never add one that has none.
 */

/**
 * The clip only connects: every frame the tile rests on is a shipped render, which is why `endCardUrl` is
 * required.
 */
interface CameraBeat {
  /**
   * Meet: an absolute URL on the bot-service (beatAssets.ts). Teams: an inline data URL, because its page blocks
   * loopback HTTP.
   */
  clipUrl: string;
  /** Only for a clip that makes sense backwards; without it the return is the crossfade. */
  reverseClipUrl?: string;
  endCardUrl: string;
  holdMs: number;
  /** The join beat. Exactly one entry should carry it. */
  hero?: boolean;
}

export interface CameraPageOpts {
  /**
   * The fallback head, for a missing or unreadable tile dir. Paid for in every navigation (about 62 KB) and kept
   * knowingly: the tile must never go blank in a meeting.
   */
  logoDataUrl: string | null;
  /**
   * The three rows as data: URLs, from scripts/render-tile-cards.mjs. Each degrades by itself (`drawIdle`). The
   * byline is a render because a canvas has no webfonts.
   */
  headDataUrl: string | null;
  wordmarkDataUrl: string | null;
  bylineDataUrl: string | null;
  wordmark: string;
  /** Drawn when `bylineDataUrl` does not decode; empty for none. On a renamed install it must not say Codefox. */
  byline: string;
  /**
   * The tile's faces as base64 TTFs (no `data:` prefix), because the bot image's `system-ui` is a CJK font. Null
   * when unreadable: the fallback stack draws.
   */
  displayFontB64?: string | null;
  bodyFontB64?: string | null;
  helpHint: string;
  /** An "r,g,b" triple. Unset is the Arctic accent; a tenant tile wears a neutral one. */
  glowRgb?: string;
  /** Small on purpose: Meet upscales, and encode cost tracks pixels. */
  width: number;
  height: number;
  fps: number;
  /**
   * The paint rate of a resting tile: a canvas track carries a frame only when painted, so a still tile at full
   * rate costs encode for nothing. The loop still ticks at `fps`. Unset, or not below `fps`: every tick paints.
   */
  idleFps?: number;
  /** Empty means beats off. */
  beats: CameraBeat[];
  /** 0 means none; the join beat still fires. */
  stingEverySec: number;
  /**
   * For clients with Teams' camera lifecycle (Zoom's web client too): inline beat assets, peer connections
   * counted for diagnostics, and no silent stand-in microphone.
   */
  teamsCompatibility: boolean;
}

export interface CameraState {
  recording: boolean;
}

/** Counts and booleans only, never media. */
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

/** Numbers and booleans only, never media or ids. */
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
     * A change a resting tile must show on the next tick. Starts true, so the first tick paints and primes the
     * hero clip.
     */
    let repaint = true;
    const recentTracks: MediaStreamTrack[] = [];
    const syntheticTracks = new WeakSet<MediaStreamTrack>();
    const syntheticStreams = new WeakSet<MediaStream>();
    const peerConnections = new Set<RTCPeerConnection>();
    let senderStatsErrors = 0;
    const pixelScale = opts.teamsCompatibility ? 2 : 1;
    // For a client that shows its camera on yet publishes nothing. Device constraints and outcomes only, never
    // media or meeting content.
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

    // Created on the first video request, so the getUserMedia patch below is installed even if canvas setup would
    // throw: once patched, no video request can reach the real camera.
    let canvas: HTMLCanvasElement | null = null;
    let ctx: CanvasRenderingContext2D | null = null;
    let logo: HTMLImageElement | null = null;
    let head: HTMLImageElement | null = null;
    let name: HTMLImageElement | null = null;
    let byline: HTMLImageElement | null = null;

    // The participant stack, centred on the tile by its ink. It must clear the status block below, which is not a
    // reserved band.
    // scripts/render-tile-cards.mjs spells these five numbers too, in its LAYOUT, and bakes the cards this
    // crossfades with. They cannot be imported here, so change both.
    /** Head ink height / tile height. */
    const HEAD_FRACTION = 0.365;
    const NAME_FRACTION = 0.4;
    const BYLINE_FRACTION = 0.175;
    const GAP_HEAD_NAME = 0.045;
    const GAP_NAME_BYLINE = 0.033;

    // Live text needs fonts of our own, because the bot image's system-ui is a CJK font. Private family names keep
    // them off the meeting page's text.
    const DISPLAY_STACK = 'CfxTileDisplay, "Liberation Sans", Arial, sans-serif';
    const BODY_STACK = 'CfxTileBody, "Liberation Sans", Arial, sans-serif';

    // Text rows are rasterised once at 2x and scaled as bitmaps: per-frame fillText snaps the font to whole
    // pixels, so a breathing name would jump. Without an offscreen 2D context (jsdom) drawIdle draws the text
    // directly.
    const PRERENDER_SCALE = 2;
    const NAME_ROW_PX = 26;
    const BYLINE_ROW_PX = 19;
    /**
     * Padded around the text band, or tall glyphs (accented capitals, the bottoms of @ and Ç) are clipped.
     * drawIdle maps the padding back off.
     */
    interface TextRow {
      bmp: HTMLCanvasElement;
      /** Resting row px × PRERENDER_SCALE. */
      px: number;
      /** In raster px. */
      pad: number;
    }
    let nameRow: TextRow | null | undefined; // undefined: not yet attempted.
    const nameRowBitmap = (): TextRow | null => {
      if (nameRow !== undefined) return nameRow;
      nameRow = null;
      const bmp = document.createElement("canvas");
      const oc = bmp.getContext("2d");
      if (oc) {
        // The direct path's look, at 2x: --brand-den-ink-dark.
        const px = NAME_ROW_PX * PRERENDER_SCALE;
        const pad = Math.ceil(0.5 * px);
        const padX = Math.ceil(0.1 * px);
        const font = "600 " + px + "px " + DISPLAY_STACK;
        oc.font = font;
        bmp.width = Math.max(1, Math.ceil(oc.measureText(opts.wordmark).width) + 2 * padX);
        bmp.height = px + 2 * pad;
        // Assigning width resets the context.
        oc.font = font;
        oc.fillStyle = "#F3EEE2";
        oc.textAlign = "center";
        oc.textBaseline = "middle";
        oc.fillText(opts.wordmark, bmp.width / 2, pad + px / 2);
        nameRow = { bmp, px, pad };
      }
      return nameRow;
    };
    let bylineRow: TextRow | null | undefined; // undefined: not yet attempted.
    const bylineRowBitmap = (): TextRow | null => {
      if (bylineRow !== undefined) return bylineRow;
      bylineRow = null;
      // "by" in the on-ink grey #9C9186; the attributed word in the brand orange #E9843A only when it is ours,
      // otherwise the tile's ink. The direct path must match.
      const match = /^(by\s+)(.*)$/i.exec(opts.byline);
      const prefix = match ? match[1] : "";
      const attributed = match ? match[2] : opts.byline;
      const bmp = document.createElement("canvas");
      const oc = bmp.getContext("2d");
      if (oc) {
        const px = BYLINE_ROW_PX * PRERENDER_SCALE;
        const pad = Math.ceil(0.5 * px);
        const padX = Math.ceil(0.1 * px);
        const byFont = "400 " + px + "px " + DISPLAY_STACK;
        const attrFont = "600 " + px + "px " + DISPLAY_STACK;
        oc.font = byFont;
        const byW = oc.measureText(prefix).width;
        oc.font = attrFont;
        bmp.width = Math.max(1, Math.ceil(byW + oc.measureText(attributed).width) + 2 * padX);
        bmp.height = px + 2 * pad;
        // Assigning width resets the context.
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
     * The source is bytes, not a url(data:) string, so the meeting page's CSP has nothing to block. Null on any
     * failure: the fallback stack draws.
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
        // This TS lib's FontFaceSet lacks `add`.
        (document.fonts as unknown as { add(f: FontFace): void }).add(face);
        return face.load();
      } catch {
        return null;
      }
    };
    /**
     * Called on the first video request only: a page full of blank iframes must not decode fonts for a tile it
     * never draws. A face that lands drops the pre-rendered rows, so they are drawn again in it.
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

    // A beat is idle, morph (clip), hold (end card), return, idle, stepped from draw() off the wall clock. Any
    // asset that will not decode turns off all beats; the camera path is never touched.
    const beats = opts.beats || [];
    const BLEND_MS = 400; // The first and last of a clip, blended onto the cards.
    const FADE_MS = 700;
    const CLIP_MS = 5000; // For a clip whose duration will not resolve.
    const STALL_MS = 2000; // Grace after that before a silent clip is advanced.
    const beat = {
      mode: "idle" as "idle" | "morph" | "hold" | "return",
      cur: -1,
      t0: 0,
      endsAt: 0, // When the hold gives way (phase-gated, see toHold).
      clipMs: 0,
      reverse: false,
      ended: false,
      pending: false,
      disabled: beats.length === 0,
    };
    const clips: (HTMLVideoElement | null)[] = [];
    const backs: (HTMLVideoElement | null)[] = []; // Null where a beat has none.
    const cards: (HTMLImageElement | null)[] = [];
    const bag: number[] = [];
    let lastSting = -1;
    const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
    /**
     * ms to the next instant the live tile looks exactly like the baked cards: a zero crossing of sin(t·1.2),
     * since scripts/render-tile-cards.mjs bakes them at mid-breath. Not a trough, where glow and scale differ most
     * and the handover shows.
     */
    const msToGlowMatch = (nowMs: number): number => {
      // Modulo π: sin is zero every half period. Added back because JS's % keeps the sign of the dividend.
      const phase = ((((nowMs / 1000) * 1.2) % Math.PI) + Math.PI) % Math.PI;
      return (((Math.PI - phase) % Math.PI) / 1.2) * 1000;
    };
    /**
     * The longest a beat with no hold may wait on the phase gate. The end card is a still, so a longer wait looks
     * like the frozen participant the beat exists to disprove; the return then starts off-phase and the dissolve
     * hides it.
     */
    const ZERO_HOLD_GATE_MS = 600;

    const stopBeat = (): void => {
      beat.mode = "idle";
      beat.cur = -1;
      beat.ended = false;
      // A beat can end outside draw, so replace its last frame on the next tick.
      repaint = true;
      for (let i = 0; i < clips.length; i++) {
        try {
          clips[i]?.pause();
          backs[i]?.pause();
        } catch {
          /* An element paused by teardown is what we wanted anyway. */
        }
      }
    };
    /** A broken beat turns off beats, never the camera. */
    const failBeats = (): void => {
      beat.disabled = true;
      beat.pending = false;
      stopBeat();
    };
    const clipLength = (v: HTMLVideoElement): number => {
      const d = v.duration;
      return typeof d === "number" && isFinite(d) && d > 0 ? d * 1000 : CLIP_MS;
    };
    const playClip = (v: HTMLVideoElement): void => {
      try {
        v.currentTime = 0;
        const p = v.play() as unknown as Promise<void> | undefined;
        // Muted autoplay needs no gesture, so a rejection means the element is broken.
        if (p && typeof p.catch === "function") p.catch(failBeats);
      } catch {
        failBeats();
      }
    };
    const makeClip = (url: string, onError: () => void): HTMLVideoElement => {
      const v = document.createElement("video");
      v.muted = true; // The only autoplay Chromium allows unprompted.
      // Set before .src, or the load starts without CORS. A non-CORS-clean video taints the canvas, and that kills
      // captureStream(), the bot's video, in a live meeting. With it, a bad response only fails the beat.
      v.crossOrigin = "anonymous";
      // These elements are created mid-join, and "auto" would pull the whole 4.2 MB library through it. Not "none":
      // the engine needs `duration` to schedule a beat. The hero is primed later (primeHero).
      v.preload = "metadata";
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
     * Buffers the join clip only, from the first painted frame, when the green room is behind us. A refusal costs
     * a slower first morph, never a beat.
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
    /** Every clip before any repeat. */
    const nextSting = (): number => {
      if (bag.length === 0) {
        for (let i = 0; i < beats.length; i++) if (!beats[i].hero) bag.push(i);
        // A hero-only library still stings.
        if (bag.length === 0) for (let i = 0; i < beats.length; i++) bag.push(i);
        for (let i = bag.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          const swap = bag[i];
          bag[i] = bag[j];
          bag[j] = swap;
        }
        // pop() takes from the end: if the refilled bag would replay the last beat, push that one deeper.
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
    /** False means unavailable or busy; never throws. */
    const fireBeat = (kind: "join" | "sting"): boolean => {
      // No canvas means Meet has not asked for video yet, and beats never create the camera themselves.
      if (beat.disabled || beat.pending || beat.mode !== "idle" || !canvas) return false;
      const idx = kind === "join" ? heroIndex() : nextSting();
      if (idx < 0 || !clips[idx]) return false;
      beat.pending = true;
      setTimeout(() => startBeat(idx), msToGlowMatch(Date.now()));
      return true;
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
      const hold = Math.max(0, beats[beat.cur]?.holdMs || 0);
      const holdEnd = nowMs + hold;
      // Both returns end by dissolving a mid-breath card into the live tile, so what must land on the matching phase
      // is the end of the leg, not its start. Hence each leg's length in the sum.
      const returnMs = rv ? clipLength(rv) : FADE_MS;
      const gate = msToGlowMatch(holdEnd + returnMs);
      // Never at the cost of freezing the tile: see ZERO_HOLD_GATE_MS.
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
        // `ended` is the real cue; the overrun covers a clip that stalls mid-decode and would freeze the tile.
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

    /** --brand-den-ground-dark. */
    const drawGround = (c: CanvasRenderingContext2D): void => {
      c.fillStyle = "#15130E";
      c.fillRect(0, 0, opts.width, opts.height);
    };

    const drawIdle = (c: CanvasRenderingContext2D, nowMs: number): void => {
      const w = opts.width;
      const h = opts.height;
      const t = nowMs / 1000;
      const pulse = 0.5 + 0.5 * Math.sin(t * 1.2);

      // The glow is Arctic accent.dark #7FB9D8 (products.json, id "recall").
      drawGround(c);
      const glowRgb = opts.glowRgb || "127,185,216";
      const glow = c.createRadialGradient(w / 2, h / 2 - 14, 10, w / 2, h / 2 - 14, 150 + 25 * pulse);
      glow.addColorStop(0, "rgba(" + glowRgb + "," + (0.28 + 0.1 * pulse).toFixed(3) + ")");
      glow.addColorStop(1, "rgba(" + glowRgb + ",0)");
      c.fillStyle = glow;
      c.fillRect(0, 0, w, h);

      // One scale over sizes and gaps, so nothing in the stack drifts against the rest.
      const scale = 1 + 0.03 * Math.sin(t * 1.2);
      // Each row is measured off its decoded artwork, as the card renderer does, so the crossfade has nothing to
      // jump over. A row that did not decode degrades by itself.
      const headImg = head || logo; // The split head, then the older fox.png.
      // An empty name or byline takes no height and no gap, and the rest re-centres.
      const showName = !!name || !!opts.wordmark;
      const showByline = !!opts.byline;
      const headH = headImg ? h * HEAD_FRACTION * scale : 0;
      const gapHead = headImg && (showName || showByline) ? h * GAP_HEAD_NAME * scale : 0;
      const nameW = w * NAME_FRACTION * scale;
      // The fallbacks' heights are their font sizes, so a missing render never changes the layout.
      const nameH = !showName ? 0 : name ? (nameW * name.height) / name.width : NAME_ROW_PX * scale;
      const gapByline = showName && showByline ? h * GAP_NAME_BYLINE * scale : 0;
      const bylineW = w * BYLINE_FRACTION * scale;
      const bylineH = !showByline ? 0 : byline ? (bylineW * byline.height) / byline.width : BYLINE_ROW_PX * scale;
      const stackH = headH + gapHead + nameH + gapByline + bylineH;
      // `stackH` sums ink heights, so this centres the ink.
      let y = (h - stackH) / 2;

      if (headImg) {
        const headW = (headH * headImg.width) / headImg.height;
        c.drawImage(headImg, (w - headW) / 2, y, headW, headH);
        y += headH + gapHead;
      }
      c.textBaseline = "middle";
      if (!showName) {
      } else if (name) {
        c.drawImage(name, (w - nameW) / 2, y, nameW, nameH);
      } else {
        const row = nameRowBitmap();
        if (row) {
          // The padding is mapped back off the tile (k scales raster to tile), so the band lands where the direct text
          // would.
          const k = nameH / row.px;
          const rowW = row.bmp.width * k;
          c.drawImage(row.bmp, (w - rowW) / 2, y - row.pad * k, rowW, row.bmp.height * k);
        } else {
          // No offscreen canvas (jsdom): draw the text directly, in --brand-den-ink-dark.
          c.fillStyle = "#F3EEE2";
          c.font = "600 " + Math.round(nameH) + "px " + DISPLAY_STACK;
          c.fillText(opts.wordmark, w / 2, y + nameH / 2);
        }
      }
      y += nameH + gapByline;
      if (!opts.byline) {
      } else if (byline && opts.byline === "by Codefox") {
        // The shipped render says "by Codefox", so use it only when that is what this install attributes.
        c.drawImage(byline, (w - bylineW) / 2, y, bylineW, bylineH);
      } else {
        const row = bylineRowBitmap();
        if (row) {
          const k = bylineH / row.px;
          const rowW = row.bmp.width * k;
          c.drawImage(row.bmp, (w - rowW) / 2, y - row.pad * k, rowW, row.bmp.height * k);
        } else {
          // No offscreen canvas (jsdom): draw the text directly. Left-aligned because its two halves have different
          // colours; textAlign is restored for the status block.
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
          // The orange is for our word only; an operator's text takes the tile's ink.
          c.fillStyle = attributed === "Codefox" ? "#E9843A" : "#F3EEE2";
          c.fillText(attributed, left + byW, mid);
          c.font = "400 " + size + "px " + DISPLAY_STACK;
          c.fillStyle = "#9C9186";
          c.fillText(prefix, left, mid);
          c.textAlign = "center";
        }
      }
    };

    const drawBeat = (c: CanvasRenderingContext2D, nowMs: number): void => {
      const w = opts.width;
      const h = opts.height;
      const card = cards[beat.cur];
      const el = nowMs - beat.t0;

      if (beat.mode === "hold") {
        // The end card is the only thing the tile may rest on; until it decodes, the idle card stands in.
        if (card) c.drawImage(card, 0, 0, w, h);
        else drawIdle(c, nowMs);
        return;
      }

      if (beat.mode === "return" && !beat.reverse) {
        // The end card dissolves off the live idle, started where the two look alike (msToGlowMatch).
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
        // The live idle stays under the clip's first 400 ms, and under a clip with no frame yet: a slow decode must
        // never black the tile out.
        const fadeIn = el < BLEND_MS;
        if (fadeIn || v.readyState < 2) drawIdle(c, nowMs);
        else drawGround(c);
        c.globalAlpha = fadeIn ? clamp01(el / BLEND_MS) : 1;
        c.drawImage(v, 0, 0, w, h);
        c.globalAlpha = 1;
        // Over the clip's last 400 ms, so the beat always lands on a shipped asset.
        if (card && left < BLEND_MS) {
          c.globalAlpha = clamp01((BLEND_MS - left) / BLEND_MS);
          c.drawImage(card, 0, 0, w, h);
          c.globalAlpha = 1;
        }
        return;
      }
      // The mirror image: the end card at the start, the live idle at the end.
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
      // The first painted frame is the earliest sign the join is past the green room.
      if (!primed) primeHero();
      if (!ctx) return; // No context (jsdom, or a loss): captureStream still runs.
      const c = ctx;
      const w = opts.width;
      const h = opts.height;
      // Set here, not per branch: the status block below centres on it too.
      c.textAlign = "center";

      // Step first, then paint: the step is what ends a beat, and the frame it ends on is an idle frame.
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
          // Any failure in the beat path ends the beat and repaints the resting tile.
          c.globalAlpha = 1;
          failBeats();
          drawIdle(c, nowMs);
        }
      }

      // Always drawn, over whatever the frame was: nothing may hide "recording".
      c.textBaseline = "alphabetic";
      const rec = statusLine(nowMs);
      if (rec) {
        // Font first: the dot is placed by measureText, which uses the current font.
        c.font = "500 20px " + BODY_STACK;
        // semantic.danger #C0362C (core.json).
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

    // One timer at `fps`: a busy tile paints every tick, a resting one every `idleStride`-th. Busy is a pending
    // repaint, recording, or any beat scheduled or running. Skipping never delays a beat: one starts on its own
    // timer, and while it runs the tile is busy.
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
      // After the paint: what draw() itself flags is already on this frame.
      repaint = false;
    };

    const ensureCanvas = (): HTMLCanvasElement => {
      if (canvas) return canvas;
      canvas = document.createElement("canvas");
      // Teams' signed-in client asks for exactly 1280x720 and never sends a track that does not match, so the tile
      // is laid out at opts.width x opts.height and rasterised `pixelScale` times larger.
      const k = pixelScale;
      canvas.width = opts.width * k;
      canvas.height = opts.height * k;
      ctx = canvas.getContext("2d");
      if (ctx && k !== 1) ctx.scale(k, k);
      registerTileFaces();
      // A row that never decodes stays null, and drawIdle draws that row's fallback.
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
            clips[i] = makeClip(b.clipUrl, failBeats);
            backs[i] = b.reverseClipUrl ? makeClip(b.reverseClipUrl, failBeats) : null;
            cards[i] = null;
            const card = new Image();
            card.crossOrigin = "anonymous"; // As the clips: set before .src.
            card.onload = () => {
              cards[i] = card;
            };
            // No end card means the beat has nothing it may rest on.
            card.onerror = failBeats;
            card.src = b.endCardUrl;
          }
        } catch {
          failBeats();
        }
        if (opts.stingEverySec > 0) {
          setInterval(() => {
            // A sting missed because a beat is running is dropped, never queued.
            fireBeat("sting");
          }, opts.stingEverySec * 1000);
        }
      }
      // setInterval, not requestAnimationFrame: it caps the cost at `fps`, and jsdom has no rAF.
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

    // On every platform: a client that checks the track against the camera it picked, or applies that id again,
    // otherwise treats the camera as failed.
    const alignSyntheticTrackIdentity = (track: MediaStreamTrack): void => {
      if (syntheticTracks.has(track)) return;
      syntheticTracks.add(track);
      // A track missing any of these keeps its native identity rather than cost the bot its camera.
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

      // Chromium gives a canvas track its own source id, and a client that applies its chosen id again is refused as
      // overconstrained. So expose the advertised id and drop only that one constraint; the rest still go through
      // Chromium.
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

    // A new stream per request, never cached: Meet stops its preview track before joining, and a stopped track is
    // ended for good, so a cached one would go black at the join.
    const cameraStream = (): MediaStream => {
      const stream = ensureCanvas().captureStream(opts.fps);
      // A new track carries no frame until the canvas is painted.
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

    // A silent stand-in for a microphone the box does not have. Never throws: without an audio context the stream
    // is video only.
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
      // Audio-only requests belong to the real gUM, errors included.
      if (!c || !c.video) return realGum(c);
      videoRequests = Math.min(Number.MAX_SAFE_INTEGER, videoRequests + 1);
      let video: MediaStreamTrack[] = [];
      try {
        video = cameraStream().getVideoTracks();
      } catch {
        videoFailures = Math.min(Number.MAX_SAFE_INTEGER, videoFailures + 1);
        // Never fall back to the real getUserMedia for video: on a box with a webcam that would broadcast it into the
        // meeting. Rejecting like a missing camera gives the avatar tile and the join carries on. This also covers
        // requests for our "codefox-camera" id.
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
        // No microphone on the box: keep the camera. Clients ask for both in one request, and failing the pair would
        // cost the tile.
        videoSuccesses = Math.min(Number.MAX_SAFE_INTEGER, videoSuccesses + 1);
        // Meet judges the pair as one request and drops the camera when the audio track is missing, so give it a
        // silent one.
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
    // Meet may call the prototype's getUserMedia directly, which an instance patch never sees: patch both.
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
      /* The instance patch above still stands. */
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
          // Meet may probe a camera's capabilities, and a missing method would throw inside Meet's own code.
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
          /* The other constructor name may still be writable. */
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
          repaint = true; // The status words changed: show them now.
        }
      },
      statusLine,
      beat: fireBeat,
    };
  } catch {
    // Injection is best effort: a throw leaves the page as it was.
  }
}

/**
 * Not `addInitScript(fn, arg)`: tsx's esbuild wraps inner functions in a module-scope `__name(...)`, which
 * fn.toString() drops, so in production the page would throw a ReferenceError that the function's own catch
 * hides. The prelude shims `__name`. The unit tests eval this string, not the function.
 */
function cameraInitScript(opts: CameraPageOpts): string {
  return `(() => {
  var __name = (fn) => fn; // esbuild keepNames shim: unused when not transformed
  (${setupVirtualCamera.toString()})(${JSON.stringify(opts)});
})();`;
}

/**
 * Asked before clicking "Turn on camera": without the patch the toggle would drive the real camera, and a box
 * with a webcam would broadcast it. It proves the script ran in this page. False on any failure, and the
 * camera stays off.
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
 * A manifest rather than a filename convention: which card a clip rests on, how long, and whether it may play
 * backwards are facts its name cannot carry. Names and types live in beatAssets.ts, so what is injected and
 * what is served cannot drift.
 */
/** Anything else is a schema mismatch. */
const BEAT_FIELDS = new Set(["clip", "reverse", "endCard", "holdMs", "hero"]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * { "beats": [ { "clip": "walk-in.webm", "endCard": "codefox-card.png", "holdMs": 2000, "hero": true },
 * { "clip": "particle-morph.webm", "reverse": "particle-morph-reverse.webm", … } ] }
 * Checked like outside input: an unreadable manifest gives `[]` (beats off), and one bad entry is dropped and
 * logged. `origin` is config.selfOrigin for Meet; Teams gets the files as data URLs, so its page makes no
 * loopback request.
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
    // No dir is normal in a checkout without the clips; a dir with no manifest is a shipping mistake.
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
  // A basename with a known extension: the service serves nothing else.
  const isName = (v: unknown, exts: readonly string[]): v is string =>
    typeof v === "string" && BEAT_ASSET_NAME.test(v) && exts.includes(extOf(v));
  // A real, non-empty file: a directory, a dangling symlink or a placeholder would 404 mid-morph.
  const playable = (n: string): boolean => {
    try {
      const st = statSync(join(beatsDir, n)); // Follows symlinks: a dangling one throws.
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
    // Drop the entry rather than guess what it meant.
    const drop = (why: string): void => {
      console.warn(`[camera] ${BEAT_MANIFEST} beat ${i} dropped: ${why}`);
    };
    if (!isRecord(e)) {
      drop("not an object");
      continue;
    }
    const unknownFields = Object.keys(e).filter((k) => !BEAT_FIELDS.has(k));
    if (unknownFields.length > 0) {
      // Written against another schema: it may mean something we would ignore.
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
    // A beat with no shipped card has nothing it may rest on.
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
    // An unusable reverse leg falls back to the crossfade. Injecting its URL anyway would fire `error` and turn
    // off every beat.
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
  if (!beats.some((b) => b.hero)) {
    const manifestPath = join(beatsDir, BEAT_MANIFEST);
    console.warn(`[camera] no hero beat in ${manifestPath}: the join beat has nothing to play`);
  } else if (beats.length === 1) {
    // The engine replays the hero rather than go silent.
    console.warn("[camera] only a hero beat is present: every sting will replay the join beat");
  }
  return beats;
}

/** Loopback and in the same process; a join must not wait on the tile. */
const BEAT_PROBE_TIMEOUT_MS = 2000;

/**
 * The page's only answer to a missing asset is to fail closed, and that looks like a healthy tile. So ask for
 * one here: does the origin serve our route, and with the CORS header the canvas needs? Never throws; false
 * means do not inject.
 */
async function beatAssetsReachable(url: string): Promise<boolean> {
  const why = (reason: string): false => {
    console.warn(`[camera] beat assets are not reachable at ${url} (${reason}): idle tile only`);
    return false;
  };
  try {
    // HEAD: the body does not cross.
    const req = fetch(url, { method: "HEAD" });
    // A race, not an AbortSignal: a wrong origin can hang on connect() for about 2 minutes. The losing fetch must
    // not surface as an unhandled rejection.
    req.catch(() => {});
    const res = await Promise.race([
      req,
      new Promise<never>((_, reject) => {
        const t = setTimeout(
          () => reject(new Error(`no answer in ${BEAT_PROBE_TIMEOUT_MS} ms`)),
          BEAT_PROBE_TIMEOUT_MS
        );
        t.unref?.(); // A probe timer must never hold the process open.
      }),
    ]);
    if (!res.ok) return why(`HTTP ${res.status}`);
    // Without this header the <video> fails to load: beats off, camera intact.
    if (!res.headers.get("access-control-allow-origin")) {
      return why("no access-control-allow-origin: a CORS-anonymous <video> would refuse it");
    }
    return true;
  } catch (err) {
    return why(err instanceof Error ? err.message : String(err));
  }
}

/**
 * Registers the script before the meeting page exists, so its first device probe sees the canvas camera. Never
 * throws: on failure the bot joins with the avatar tile.
 * `assetOrigin` is where the browser reaches this service; Teams blocks loopback media, so its clips are
 * inlined. Never a Playwright route: Meet's service worker gets those requests first.
 */
export async function installVirtualCamera(
  context: BrowserContext,
  logoPath: string,
  tileDir?: string,
  beatsDir?: string,
  assetOrigin: string = config.selfOrigin,
  teamsCompatibility = false,
  tenant?: { image?: string | null; name?: string | null; product?: string | null; byline?: string },
  idleFps?: number,
): Promise<void> {
  try {
    /**
     * A tenant's art replaces the shipped stack: its picture for the head, its name as text for the ARCTIC MEET
     * render. Either is enough. The caller decides what counts as a rename (worker/real.ts), so an install renamed
     * through env is not taken for a tenant.
     * It also turns motion off: every beat lands on an Arctic card, which would put our brand in a customer's
     * call.
     */
    const tenantArt = tenant?.image || null;
    const tenantName = tenant?.name || null;
    const tenantProduct = tenant?.product || null;
    const tenantBranded = !!(tenantArt || tenantName || tenantProduct);
    // One service route serves both dirs (server.ts).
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
        // A malformed origin or an unreadable inline asset: keep the camera, drop the beats.
        beats = [];
        const source = inlineBeatAssets
          ? "inline beat library"
          : `beat asset origin ${JSON.stringify(assetOrigin)}`;
        console.warn(
          `[camera] ${source} is unusable: idle tile only:`,
          err instanceof Error ? err.message : err
        );
      }
      // A valid origin may still not answer.
      if (
        !inlineBeatAssets &&
        beats.length > 0 &&
        !(await beatAssetsReachable(beats[0].clipUrl))
      ) {
        beats = [];
      }
    }
    // The names scripts/render-tile-cards.mjs writes. Null when unreadable, and that row degrades by itself.
    const tileAsset = (file: string): string | null =>
      tileDir ? loadLogoDataUrl(join(tileDir, file)) : null;
    // Null when absent: the fallback stack draws.
    const tileFont = (file: string): string | null =>
      tileDir ? loadFontB64(join(tileDir, "fonts", file)) : null;
    const tileName = tenantProduct || tenantName || BRAND_NAME;
    const opts: CameraPageOpts = {
      logoDataUrl: tenantArt ?? loadLogoDataUrl(logoPath),
      headDataUrl: tenantArt ?? tileAsset("head-arctic.png"),
      // Null when the name must be drawn as text: the shipped render says ARCTIC MEET, which a renamed notetaker
      // must not show.
      wordmarkDataUrl:
        tenantBranded || !useShippedWordmark(BRAND_NAME, tileDir)
          ? null
          : tileAsset("wordmark-arctic-meet.png"),
      bylineDataUrl: tileAsset("byline-by-codefox.png"),
      // Every participant reads this. Under a tenant's picture, which is their logo, a name and byline would only
      // repeat it, so the picture stands alone.
      wordmark: tenantArt ? "" : tileName,
      byline: tenantArt ? "" : tileByline(tenant?.byline ?? BRAND_BYLINE, tileName),
      displayFontB64: tileFont("Sora-latin.ttf"),
      bodyFontB64: tileFont("SourceSans3-latin.ttf"),
      // Must match the greeting and the help table (handleForBrand).
      helpHint: `"@${handleForBrand(tenantProduct ?? undefined)} help" in chat for commands`,
      // A soft white, not Arctic's blue.
      ...(tenantBranded ? { glowRgb: "243,238,226" } : {}),
      width: 640,
      height: 360,
      fps: 15,
      // JSON.stringify drops an undefined key, and the page then paints every tick.
      idleFps,
      beats,
      stingEverySec: beats.length > 0 ? config.cameraStingSec : 0,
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
 * "" when it would only repeat the name: "Acme meet" by "Acme". Compared case-insensitively, without the "by
 * ".
 */
function tileByline(byline: string, name: string): string {
  const words = (s: string) => s.toLowerCase().split(/\s+/).filter(Boolean);
  const attributed = words(byline.replace(/^by\s+/i, ""));
  const named = new Set(words(name));
  return attributed.length > 0 && attributed.every((word) => named.has(word)) ? "" : byline;
}

/** Null when unreadable. */
function loadLogoDataUrl(path: string): string | null {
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

/** No data: prefix: a url(data:) font is a fetch, which the meeting page's CSP can block. Null when unreadable. */
function loadFontB64(path: string): string | null {
  try {
    return readFileSync(path).toString("base64");
  } catch {
    return null;
  }
}

/** On transitions, not on a poll. Never throws: the page may be mid-teardown. */
export async function pushCameraState(page: Page, state: CameraState): Promise<void> {
  await page
    .evaluate((s) => {
      (window as unknown as { __cfxCamera?: { setState(s: unknown): void } }).__cfxCamera?.setState(s);
    }, state)
    .catch(() => {});
}

/** The page decides whether it can, and a decline is `false`. Never throws. */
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
