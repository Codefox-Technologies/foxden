import { z } from "zod/v3";
import { MAX_QUESTION } from "@/lib/rooms/visits/track";
import { relativeLuminance } from "@/packages/brand/src/contrast.mjs";

/**
 * What a sandboxed frame may tell the page that drew it. A message is trusted only from the frame's own
 * window, from an opaque origin, and only in these shapes: anything else, an extra key included, is
 * ignored.
 * A room's page names an item to open, never an address, and its question is sent only after the reader
 * says yes. `library:active` tells the visit tracker the reader did something inside the frame.
 * `library:window` (`<html data-frame="window">`) asks for a frame the size of the screen that sends no
 * heights. `library:here` answers `library:still` with the number asked and the frame's key.
 */
const TONE = /^rgb\((\d{1,3}), (\d{1,3}), (\d{1,3})\)$/;

const MESSAGE = z.discriminatedUnion("type", [
  z.object({ type: z.literal("library:ready") }).strict(),
  z.object({ type: z.literal("library:height"), px: z.number().int().min(0).max(1_000_000) }).strict(),
  z.object({ type: z.literal("library:sections"), items: z.array(z.object({ id: z.string().min(1).max(200), top: z.number().int(), height: z.number().int().min(0) }).strict()).max(500) }).strict(),
  z.object({ type: z.literal("library:scroll"), y: z.number().int().min(0).max(10_000_000) }).strict(),
  z.object({ type: z.literal("library:link"), href: z.string().max(2000).url() }).strict(),
  z.object({ type: z.literal("library:open"), item: z.string().min(1).max(200) }).strict(),
  z.object({ type: z.literal("library:ask"), body: z.string().min(1).max(MAX_QUESTION) }).strict(),
  z.object({ type: z.literal("library:tone"), ground: z.string().regex(TONE) }).strict(),
  z.object({ type: z.literal("library:active") }).strict(),
  z.object({ type: z.literal("library:window") }).strict(),
  z.object({ type: z.literal("library:here"), n: z.string().min(1).max(64), k: z.string().max(64) }).strict(),
]);

export type FrameMessage = z.infer<typeof MESSAGE>;

/** What a frame said, when it is one of the shapes above; null for anything else. */
export function readFrameMessage(data: unknown): FrameMessage | null {
  const parsed = MESSAGE.safeParse(data);
  return parsed.success ? parsed.data : null;
}

/**
 * A second document in the frame is never Library's doing, but a sealed frame also reports a load when its
 * page only moved within itself (a hash route in WebKit, Back in Chromium). So the page asks, and ends the
 * frame when nothing answers with its key. With scripts off nothing can answer, and nothing can send the
 * frame anywhere either, so it is let be.
 * This is a tripwire, not what holds the frame: that is the page's `frame-src` guard, frame paths that
 * answer once, and csp.ts's second policy.
 */
export const laterLoad = (mode: "scripts" | "static"): "ask" | "ignore" => (mode === "scripts" ? "ask" : "ignore");

export const STILL_MS = 2000;

/**
 * The key was readable once, by Library's runtime, before any line of the page ran
 * (lib/artifacts/runtime.ts), so a page that replaced the one served cannot give it.
 */
export const stillThere = (message: FrameMessage, n: string, key: string): boolean => message.type === "library:here" && message.n === n && key.length > 0 && message.k === key;

/** A frame is never shorter than this, so a page of one line is still a sheet to read. */
const MIN_HEIGHT = 120;
/** Nor taller: past this the frame keeps this height and its content scrolls within it. */
const MAX_HEIGHT = 12_000;
/** A second move the same way this soon after the first means the content's height follows the frame's own. */
const FOLLOW_MS = 800;

const clampHeight = (px: number) => Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(px)));

export interface Sizing {
  /** The height last given (0 before the first report), when, and which way it moved to get there. */
  to: number;
  at: number;
  way: -1 | 0 | 1;
  /** The height it had before that move (0 where it has not moved yet). */
  from?: number;
  /** Its content follows its own height: it keeps a fixed height and scrolls within, and no report moves it again. */
  scrolls: boolean;
}

export const NO_SIZE: Sizing = { to: 0, at: 0, way: 0, scrolls: false };

/**
 * The frame's size after its content reports being `px` tall, following it both ways. Content whose height
 * follows the frame's own (`100vh`) would chase it without end, so a frame asked to move again the same
 * way straight after it moved is fixed and scrolls within. A report that takes it straight back to the
 * height it just grew from is ignored: a page measured two ways that disagree would flip forever.
 */
export function sized(was: Sizing, px: number, now: number): Sizing {
  if (was.scrolls) return was;
  const to = clampHeight(px);
  if (was.to && Math.abs(to - was.to) <= 1) return was;
  const way = !was.to ? 0 : to > was.to ? 1 : -1;
  if (way !== 0 && way === was.way && now - was.at < FOLLOW_MS) return { ...was, scrolls: true };
  if (way === -1 && was.way === 1 && was.from && Math.abs(to - was.from) <= 1 && now - was.at < FOLLOW_MS) return was;
  return { to, at: now, way, from: was.to, scrolls: false };
}

/**
 * The cuts are where each ink still holds 4.5 to 1 against the ground (WCAG relative luminance). Null for
 * anything that is not a colour.
 */
export function groundTone(ground: string): "dark" | "mid" | "light" | null {
  const m = TONE.exec(ground);
  if (!m) return null;
  const hex = `#${m.slice(1).map((v) => Math.min(255, Number(v)).toString(16).padStart(2, "0")).join("")}`;
  const luminance = relativeLuminance(hex);
  return luminance < 0.18 ? "dark" : luminance < 0.85 ? "mid" : "light";
}
