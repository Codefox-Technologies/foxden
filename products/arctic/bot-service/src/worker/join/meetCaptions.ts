/**
 * Google Meet live captions as text: the lines Meet itself shows, each with the
 * name Meet gives its speaker. The bot already turns captions on to learn who is
 * talking (meetSpeaker.ts); this reads the words too.
 *
 * Like `readActiveSpeaker`, `readCaptionLines` is SELF-CONTAINED: it runs inside
 * the page, takes its selectors as plain data and references nothing from module
 * scope. It finds a line by structure, not by class: the speaker badge marks a
 * line, and the line is the widest element around that badge that holds no other
 * badge. The badge class is the one obfuscated name it needs (SPEAKER_SELECTORS).
 */

import { SPEAKER_SELECTORS, type SpeakerSelectors } from "./meetSpeaker.js";
import { serializedPageCall } from "./pageEvaluate.js";

export interface CaptionLine {
  speaker: string;
  text: string;
}

export interface CaptionRead {
  /** The lines on screen now, oldest first. Meet keeps only the last few. */
  lines: CaptionLine[];
  /** False when no caption region is mounted (captions off, or a selector drifted). */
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
    // Widest ancestor under the region that still holds only this badge.
    let block: Element = badge;
    while (block.parentElement && block.parentElement !== region) {
      if (block.parentElement.querySelectorAll(cfg.badgeSel).length > 1) break;
      block = block.parentElement;
    }
    const full = squash(block.textContent);
    // The badge text leads the block (name, then words); take it off the front.
    const text = full.startsWith(speaker) ? squash(full.slice(speaker.length)) : full;
    if (text) lines.push({ speaker, text });
  }
  return { lines, regionFound: true };
}
