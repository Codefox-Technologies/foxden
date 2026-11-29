import { z } from "zod/v3";
import { MAX_QUESTION } from "@/lib/rooms/visits/track";
import { relativeLuminance } from "@/packages/brand/src/contrast.mjs";

/**
 * What a sandboxed frame may tell the page that drew it, and how the page
 * sizes the frame from it. Pure, so the frame component (./ArtifactFrame.tsx) and its test read one answer. A message
 * is trusted only from the frame's own window, from an opaque origin, and only in these shapes: anything else, an
 * extra key included, is ignored.
 *
 * The last three are a room's: a page that is a room asks for one of the room's
 * items to be opened, by a name the page around it looks up in the server's own list (never an address), hands over
 * a question its reader wrote, which the page around it sends only after the reader says yes, and says what colour
 * its ground is, so the room's own strip can sit quietly under it. `library:active` says the reader pressed, typed,
 * wheeled or scrolled inside the frame, which the page around it cannot see, so a room's visit tracker counts them.
 *
 * `library:window` says the page is an app (`<html data-frame="window">`): it is given a frame the size of the
 * screen that scrolls within itself, and sends no heights. `library:here` answers the page's `library:still`, asked
 * after a load of the frame it did not expect, with the number it was asked with and the frame's key (`stillThere`).
 */
/** An opaque colour as a browser's computed style writes it, and nothing else a style could carry. */
const TONE = /^rgb\((\d{1,3}), (\d{1,3}), (\d{1,3})\)$/;

export const MESSAGE = z.discriminatedUnion("type", [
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
 * What the page does about a load of the frame after its first. The frame's one load is the page it was given, and
 * a second document in it is never the Library's doing, so a later load has always ended the frame. But a sealed
 * frame also reports a load when its page only moved within itself (a hash route or an in-page link in WebKit, Back
 * after one in Chromium), with the same page still there. So the page asks the frame whether the page it was given
 * is still there (`ask`), and ends it only when nothing answers with the frame's key. With scripts off nothing in
 * the frame can answer, and nothing in it can send the frame anywhere either (inline.ts leaves it no link but
 * in-page ones, no form target and no refresh), so a later load is one of those and is let be (`ignore`).
 *
 * This is a tripwire and a tidy-up, not what holds the frame. What holds it is that nothing but the Library's own
 * frame paths may load in it (the page's `frame-src` guard), that those answer a frame once and are inert after,
 * and that a page cannot write itself a new document (csp.ts's second policy). A page that goes somewhere before
 * its first load has finished is never asked, and is left on one of those inert answers.
 */
export const laterLoad = (mode: "scripts" | "static"): "ask" | "ignore" => (mode === "scripts" ? "ask" : "ignore");

/** How long the frame has to answer `library:still` before it is ended. */
export const STILL_MS = 2000;

/**
 * Whether a message is the frame's answer to the question numbered `n`: `library:here` with that number and the
 * key the frame was drawn with. The key was readable once, by the Library's runtime, before any line of the page
 * ran (lib/artifacts/runtime.ts), so a page that replaced the one served cannot give it.
 */
export const stillThere = (message: FrameMessage, n: string, key: string): boolean => message.type === "library:here" && message.n === n && key.length > 0 && message.k === key;

/** A frame is never shorter than this, so a page of one line is still a sheet to read. */
export const MIN_HEIGHT = 120;
/** Nor taller: past this the frame keeps this height and its content scrolls within it. */
export const MAX_HEIGHT = 12_000;
/** A second move the same way this soon after the first means the content's height follows the frame's own. */
export const FOLLOW_MS = 800;

/** The height a frame is given for content `px` tall. */
export const clampHeight = (px: number) => Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(px)));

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
 * The frame's size after its content reports being `px` tall. It follows the content both ways: taller when a tab
 * opens or an image loads, shorter when one closes or the page was simply shorter than the frame it was first drawn
 * in. Content whose height follows the frame's own (`100vh` sections) would chase it without end, up or down, so a
 * frame that is asked to move again the same way straight after it moved is given a fixed height and scrolls within.
 * A report of the height it already has changes nothing. Nor does one that takes it straight back down to the height
 * it just grew from: a page measured two ways that disagree (a last paragraph's margin, counted by the scroll height
 * and not by where the body ends) asked for one height, then the other, without end, and everything under the frame
 * moved with it. It keeps the taller of the two, which is the one that holds all of the page.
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
 * How what the room draws on a ground a frame reported must be inked: on a dark ground its words are light; on one
 * in between they are the strongest ink; near white they may be quiet. By the colour's relative luminance (WCAG's
 * formula, the suite's one copy in `packages/brand/src/contrast.mjs`), cut where each ink still holds 4.5 to 1. Null for anything that is not a colour.
 */
export function groundTone(ground: string): "dark" | "mid" | "light" | null {
  const m = TONE.exec(ground);
  if (!m) return null;
  const hex = `#${m.slice(1).map((v) => Math.min(255, Number(v)).toString(16).padStart(2, "0")).join("")}`;
  const luminance = relativeLuminance(hex);
  return luminance < 0.18 ? "dark" : luminance < 0.85 ? "mid" : "light";
}
