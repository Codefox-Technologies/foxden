import type { Page } from "playwright";
import { serializedPageCall } from "./pageEvaluate.js";
import type { ReceiveVideoResult } from "./types.js";

/**
 * Teams and Zoom have no receive setting the bot can drive, so stop drawing the participants' video while
 * nothing records it. Only the <video> elements are hidden: the tiles stay, because the speaker and roster
 * reads use them. Video that Zoom paints into a canvas is not covered.
 */
const HIDDEN_VIDEO_STYLE_ID = "__cfx-hidden-video";

function toggleHiddenVideo(arg: { hide: boolean; id: string }): "applied" | "already" {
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

/** Never throws. */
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
