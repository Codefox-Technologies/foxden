import type { SpeakerRead } from "./meetSpeaker.js";
import { serializedPageCall } from "./pageEvaluate.js";

export interface TeamsSpeakerSelectors {
  captionWrapper: string;
  captionAuthor: string;
  tileSel: string;
  voiceOutline: string;
  speakingClass: string;
  liveRosterItem: string;
}

export const TEAMS_SPEAKER_SELECTORS: TeamsSpeakerSelectors = {
  captionWrapper:
    '[data-tid="closed-caption-renderer-wrapper"], ' +
    '[data-tid="closed-caption-v2-virtual-list-content"]',
  captionAuthor: '[data-tid="author"]',
  tileSel: '[data-stream-type="Video"], [data-cid="calling-participant-stream"]',
  voiceOutline: '[data-tid="voice-level-stream-outline"]',
  speakingClass: "vdi-frame-occlusion",
  liveRosterItem: '[data-tid="menur1j"]',
};

/** Exact self-contained expression evaluated in the Teams page. */
export function teamsSpeakerEvaluationSource(
  cfg: TeamsSpeakerSelectors,
): string {
  return serializedPageCall(readTeamsSpeaker, cfg);
}

/**
 * Read Teams' best current speaker signal. Strategy ladder, most reliable first:
 *   1. speaking-tile: the ONE tile (or live-roster row) whose voice-level
 *                      outline is lit. It follows the audio within a few
 *                      hundred ms and goes dark when the person stops.
 *   2. badge:         the last caption author. Captions are a history, not a
 *                      live signal: the newest line lands a second or two after
 *                      the speech, its author stays "last" through every
 *                      silence, and a line re-rendered as Teams revises it can
 *                      reorder authors. Reading it first filed the opening words
 *                      of every turn under the previous speaker. It now decides
 *                      only when no outline is lit (speaker view, a tile off
 *                      screen), and breaks a tie when several are (overlap).
 *
 * Keep this closure-free: production serializes it into Chromium rather than
 * executing it in Node.
 */
export function readTeamsSpeaker(cfg: TeamsSpeakerSelectors): SpeakerRead {
  const textName = (value: string | null | undefined): string | null => {
    const name = (value || "").trim();
    return name || null;
  };
  const ariaName = (value: string | null | undefined): string | null => {
    const name = (value || "").split(",")[0].trim();
    return name || null;
  };
  const isSpeaking = (root: Element): boolean => {
    const outlines = Array.from(root.querySelectorAll(cfg.voiceOutline));
    return outlines.some((outline) => outline.classList.contains(cfg.speakingClass));
  };
  const tileName = (tile: Element): string | null => {
    if (tile.matches('[data-cid="calling-participant-stream"]')) {
      return ariaName(tile.getAttribute("aria-label"));
    }
    if (tile.matches('[data-stream-type="Video"]')) {
      const tid = textName(tile.getAttribute("data-tid"));
      if (tid && !["menur1j", "voice-level-stream-outline"].includes(tid)) return tid;
    }
    return ariaName(tile.getAttribute("aria-label"));
  };

  const wrappers = Array.from(document.querySelectorAll(cfg.captionWrapper));
  let badgeCount = 0;
  let lastAuthor: string | null = null;
  for (const wrapper of wrappers) {
    const authors = Array.from(wrapper.querySelectorAll(cfg.captionAuthor));
    badgeCount += authors.length;
    for (const author of authors) {
      const name = textName(author.textContent);
      if (name) lastAuthor = name;
    }
  }

  const tiles = Array.from(document.querySelectorAll(cfg.tileSel));
  const liveRoster = Array.from(document.querySelectorAll(cfg.liveRosterItem));
  const rosterNames = new Set<string>();
  for (const tile of tiles) {
    const name = tileName(tile);
    if (name) rosterNames.add(name);
  }
  for (const item of liveRoster) {
    const name = ariaName(item.getAttribute("aria-label"));
    if (name) rosterNames.add(name);
  }

  const result: SpeakerRead = {
    speaker: null,
    strategy: "none",
    regionFound: wrappers.length > 0,
    badgeCount,
    tileCount: tiles.length + liveRoster.length,
    rosterNameCount: rosterNames.size,
  };

  // Every distinct name whose outline is lit right now, tiles first.
  const speaking: string[] = [];
  for (const tile of tiles) {
    if (!isSpeaking(tile)) continue;
    const name = tileName(tile);
    if (name && !speaking.includes(name)) speaking.push(name);
  }
  for (const item of liveRoster) {
    if (!isSpeaking(item)) continue;
    const name = ariaName(item.getAttribute("aria-label"));
    if (name && !speaking.includes(name)) speaking.push(name);
  }

  if (speaking.length === 1) {
    result.speaker = speaking[0];
    result.strategy = "speaking-tile";
    return result;
  }
  if (speaking.length > 1) {
    // Overlap: the caption author breaks the tie only when it is one of the
    // people actually lit. A caption author nobody's outline backs is the
    // previous turn, so an unbroken tie reads as no sample.
    if (lastAuthor && speaking.includes(lastAuthor)) {
      result.speaker = lastAuthor;
      result.strategy = "speaking-tile";
    }
    return result;
  }
  if (lastAuthor) {
    result.speaker = lastAuthor;
    result.strategy = "badge";
    return result;
  }
  return result;
}
