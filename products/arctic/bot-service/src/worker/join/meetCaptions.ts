/**
 * Meet's captions as text, with the name Meet gives each speaker. `readCaptionLines` runs inside the page, so
 * it is self-contained. It finds a line by structure: the widest element around a speaker badge that holds no
 * other badge.
 */

import { SPEAKER_SELECTORS, type SpeakerSelectors } from "./meetSpeaker.js";
import { serializedPageCall } from "./pageEvaluate.js";

export interface CaptionLine {
  speaker: string;
  text: string;
}

export interface CaptionRead {
  /** Oldest first. Meet keeps only the last few. */
  lines: CaptionLine[];
  /** Captions are off, or a selector changed. */
  regionFound: boolean;
}

export function meetCaptionsEvaluationSource(cfg: SpeakerSelectors = SPEAKER_SELECTORS): string {
  return serializedPageCall(readCaptionLines, cfg);
}

export function readCaptionLines(cfg: SpeakerSelectors): CaptionRead {
  let region: Element | null = null;
  for (const sel of cfg.regionSelectors) {
    const el = document.querySelector(sel);
    if (el) {
      region = el;
      break;
    }
  }
  if (!region) {
    const lives = Array.from(document.querySelectorAll("[aria-live]"));
    for (const el of lives) {
      if (el.querySelector(cfg.badgeSel)) {
        region = el;
        break;
      }
    }
  }
  if (!region) return { lines: [], regionFound: false };

  const squash = (s: string | null): string => (s || "").replace(/\s+/g, " ").trim();
  const badges = Array.from(region.querySelectorAll(cfg.badgeSel));
  const lines: CaptionLine[] = [];
  for (const badge of badges) {
    const speaker = squash(badge.textContent);
    if (!speaker) continue;
    let block: Element = badge;
    while (block.parentElement && block.parentElement !== region) {
      if (block.parentElement.querySelectorAll(cfg.badgeSel).length > 1) break;
      block = block.parentElement;
    }
    const full = squash(block.textContent);
    const text = full.startsWith(speaker) ? squash(full.slice(speaker.length)) : full;
    if (text) lines.push({ speaker, text });
  }
  return { lines, regionFound: true };
}
