import type { Page } from "playwright";
import { serializedPageCall } from "./pageEvaluate.js";
import type { ReceiveVideoResult } from "./types.js";

/**
 * Teams' and Zoom's stand-in for Meet's "audio only": stop drawing the
 * participants' video while nothing records it. Neither web client has a
 * receive setting the bot can drive, but laying out and compositing the video
 * tiles is over a third of what video costs: measured (four
 * 360p participants, Chrome 153), 0.68 cores with the tiles drawn and 0.43
 * with every <video> undisplayed, still decoding.
 *
 * Nothing the bot reads for speakers, the roster or the people count is a
 * video frame (teamsSpeaker.ts and zoomSpeaker.ts read the tiles' attributes
 * and names), so only the <video> elements go; their tiles stay. A video Zoom
 * paints into a canvas is not covered.
 */
export const HIDDEN_VIDEO_STYLE_ID = "__cfx-hidden-video";

/** Page side: add or remove the style, and say whether anything changed. */
export function toggleHiddenVideo(arg: { hide: boolean; id: string }): "applied" | "already" {
  const existing = document.getElementById(arg.id);
  if (arg.hide) {
    if (existing) return "already";
    const style = document.createElement("style");
    style.id = arg.id;
    style.textContent = "video { display: none !important; }";
    (document.head ?? document.documentElement).appendChild(style);
    return "applied";
  }
  if (!existing) return "already";
  existing.remove();
  return "applied";
}

/** JoinModule.setReceiveVideo for Teams and Zoom. Never throws. */
export async function setVideoTilesHidden(
  page: Page,
  mode: ReceiveVideoResult["mode"],
  opts: { now?: () => number } = {},
): Promise<ReceiveVideoResult> {
  const now = opts.now ?? Date.now;
  const started = now();
  try {
    const outcome = (await page.evaluate(
      serializedPageCall(toggleHiddenVideo, { hide: mode === "audio-only", id: HIDDEN_VIDEO_STYLE_ID }),
    )) as "applied" | "already";
    return { mode, outcome, ms: now() - started };
  } catch {
    return { mode, outcome: "error", ms: now() - started };
  }
}
