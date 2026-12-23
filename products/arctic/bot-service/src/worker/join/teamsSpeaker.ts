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

export function teamsSpeakerEvaluationSource(
  cfg: TeamsSpeakerSelectors,
): string {
  return serializedPageCall(readTeamsSpeaker, cfg);
}

/**
 * The one lit tile first: it follows the audio within a few hundred ms. The last caption author is a history
 * (its line lands a second or two late and stays "last" through silence), so it decides only when no outline
 * is lit, or breaks a tie. Runs in the page: no closures.
 */
function readTeamsSpeaker(cfg: TeamsSpeakerSelectors): SpeakerRead {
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
    // The caption author breaks a tie only when they are one of those lit; otherwise it is the last turn's, and a
    // tie reads as no sample.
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
