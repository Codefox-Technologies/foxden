import type { SpeakerRead } from "./meetSpeaker.js";
import { serializedPageCall } from "./pageEvaluate.js";

/** `readZoomSpeaker` runs inside the page, so keep it self-contained: selectors come in as data. */

export interface ZoomSpeakerSelectors {
  captionRegion: string;
  captionAuthor: string;
  captionItem: string;
  tile: string;
  tileName: string;
  speakingTile: string;
  speakingClassFragments: string[];
  /**
   * Only the markers that follow the audio. Not the speaker-view frame, which keeps the last talker through
   * silence and shows whoever is pinned.
   */
  talkingTile: string;
  talkingClassFragments: string[];
  /** For a build that renamed every caption class. */
  liveRegion: string;
  /**
   * Never read these as captions: a sender label in the chat is a roster name, so the last person to chat would
   * become the speaker. Not checked against a live client.
   */
  excludeRegion: string;
}

export interface ZoomSpeakerContext {
  /** The bot fills the speaker frame while it is alone, so without this every early line is given to it. */
  selfName?: string;
  /** Speaker view draws one tile, too few names for the roster-caption step. */
  rosterNames?: string[];
}

/**
 * Zoom's class names are readable, so `[class*=]` fragments survive a new build. Keep them specific: "name"
 * matches half the chat panel.
 */
export const ZOOM_SPEAKER_SELECTORS: ZoomSpeakerSelectors = {
  captionRegion:
    '[class*="live-transcription-subtitle"], [class*="closed-caption"], ' +
    '#live-transcription-subtitle, [class*="transcript-list"], ' +
    '[aria-label*="caption" i][role="region"]',
  captionAuthor:
    '[class*="subtitle__item-name"], [class*="transcript-list-item__name"], ' +
    '[class*="caption__name"], [class*="speaker-name"]',
  captionItem:
    '[class*="subtitle__item"], [class*="transcript-list-item"], ' +
    '[class*="closed-caption__item"]',
  tile:
    '[class*="speaker-active-container__video-frame"], ' +
    '[class*="gallery-video-container__video-frame"], ' +
    '[class*="video-avatar__avatar"][class*="container"], ' +
    '[class*="main-view__video-frame"]',
  tileName:
    '[class*="video-avatar__avatar-name"], [class*="video-avatar__avatar-title"], ' +
    '[class*="video-avatar__avatar-footer"], [class*="participant-name"]',
  speakingTile:
    '[class*="speaker-active-container__video-frame"], ' +
    '[class*="video-avatar__avatar-talking"], [data-is-speaking="true"]',
  speakingClassFragments: ["talking", "speaking", "active-speaker", "speaker-active"],
  talkingTile: '[class*="video-avatar__avatar-talking"], [data-is-speaking="true"]',
  talkingClassFragments: ["talking", "is-speaking"],
  liveRegion: "[aria-live]",
  excludeRegion:
    '[class*="chat-container"], [class*="chat-virtualized-list"], #chat-list-content, ' +
    '[class*="chat-box"], [class*="participants-section-container"], [class*="participants-ul"]',
};

export function zoomSpeakerEvaluationSource(
  cfg: ZoomSpeakerSelectors,
  ctx: ZoomSpeakerContext = {},
): string {
  return serializedPageCall(readZoomSpeaker, { ...cfg, ...ctx });
}

/**
 * Most reliable first:
 * 0. the one tile whose talking ring is lit. It follows the audio; a caption author lands late and stays
 * through silence. Several lit: the caption author if among them, else no sample.
 * 1. the last caption author, the only signal that survives gallery view and pinning.
 * 2. the last caption text that is a known name, which survives a renamed class.
 * 3. a tile marked as talking, before captions are up.
 * `selfName` never resolves. Runs in the page: no closures.
 */
function readZoomSpeaker(
  cfg: ZoomSpeakerSelectors & ZoomSpeakerContext,
): SpeakerRead {
  const clean = (value: string | null | undefined): string | null => {
    const name = (value || "").replace(/\s+/g, " ").trim();
    if (!name) return null;
    // Zoom adds labels to names ("Ada Lovelace, muted") and a colon to caption authors.
    const trimmed = name.replace(/[:,]\s*$/, "").trim();
    return trimmed || null;
  };
  const comparable = (value: string): string =>
    value.toLowerCase().replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  const selfKey = cfg.selfName ? comparable(cfg.selfName) : "";
  const isSelf = (name: string): boolean => selfKey !== "" && comparable(name) === selfKey;
  const ariaName = (element: Element): string | null =>
    clean((element.getAttribute("aria-label") || "").split(",")[0]);

  const talking = (element: Element): boolean => {
    if (element.matches(cfg.talkingTile)) return true;
    const className =
      typeof element.className === "string"
        ? element.className
        : element.getAttribute("class") || "";
    const haystack = className.toLowerCase();
    if (cfg.talkingClassFragments.some((fragment) => haystack.includes(fragment))) return true;
    return element.querySelector(cfg.talkingTile) !== null;
  };

  const nameOf = (tile: Element): string | null => {
    for (const node of Array.from(tile.querySelectorAll(cfg.tileName))) {
      const name = clean(node.textContent);
      if (name) return name;
    }
    return ariaName(tile);
  };

  const marked = (element: Element): boolean => {
    if (element.matches(cfg.speakingTile)) return true;
    const className =
      typeof element.className === "string"
        ? element.className
        : element.getAttribute("class") || "";
    const haystack = className.toLowerCase();
    if (cfg.speakingClassFragments.some((fragment) => haystack.includes(fragment))) {
      return true;
    }
    return Array.from(element.querySelectorAll(cfg.speakingTile)).length > 0;
  };

  // The selectors match by fragment, so a container and its rows can both match: keep the outermost, or an
  // author counts twice.
  const outermost = (elements: Element[]): Element[] =>
    elements.filter(
      (element) => !elements.some((other) => other !== element && other.contains(element)),
    );
  const excluded = (element: Element): boolean =>
    element.matches(cfg.excludeRegion) || element.closest(cfg.excludeRegion) !== null;

  const tiles = outermost(Array.from(document.querySelectorAll(cfg.tile)));
  const rosterNames = new Set<string>();
  for (const tile of tiles) {
    const name = nameOf(tile);
    if (name) rosterNames.add(name);
  }
  const knownNames = new Set<string>(rosterNames);
  for (const name of cfg.rosterNames || []) {
    const cleaned = clean(name);
    if (cleaned) knownNames.add(cleaned);
  }
  for (const name of Array.from(knownNames)) if (isSelf(name)) knownNames.delete(name);

  let regions = outermost(
    Array.from(document.querySelectorAll(cfg.captionRegion)).filter((region) => !excluded(region)),
  );
  if (regions.length === 0) {
    // For a build that renamed its caption classes: a live region with an author, or one whose text holds a known
    // name plus other words.
    const lives = Array.from(document.querySelectorAll(cfg.liveRegion)).filter(
      (element) => !excluded(element),
    );
    const byAuthor = lives.find((element) => element.querySelector(cfg.captionAuthor) !== null);
    const byText = byAuthor
      ? undefined
      : lives.find((element) => {
          const text = (element.textContent || "").trim();
          for (const name of knownNames) {
            if (text.length > name.length + 10 && text.includes(name)) return true;
          }
          return false;
        });
    const found = byAuthor ?? byText;
    if (found) regions = [found];
  }

  let badgeCount = 0;
  let lastAuthor: string | null = null;
  for (const region of regions) {
    const authors = Array.from(region.querySelectorAll(cfg.captionAuthor));
    badgeCount += authors.length;
    for (const author of authors) {
      const name = clean(author.textContent);
      if (name && !isSelf(name)) lastAuthor = name;
    }
    // Some builds label the row instead ("Ada Lovelace says …").
    if (authors.length === 0) {
      for (const item of Array.from(region.querySelectorAll(cfg.captionItem))) {
        const label = item.getAttribute("aria-label") || "";
        const said = label.match(/^(.+?)\s+(?:says|said)\b/i);
        const name = clean(said?.[1] ?? null);
        if (name && !isSelf(name)) {
          badgeCount += 1;
          lastAuthor = name;
        }
      }
    }
  }


  const result: SpeakerRead = {
    speaker: null,
    strategy: "none",
    regionFound: regions.length > 0,
    badgeCount,
    tileCount: tiles.length,
    rosterNameCount: rosterNames.size,
  };

  const lit: string[] = [];
  for (const tile of tiles) {
    if (!talking(tile)) continue;
    const name = nameOf(tile);
    if (name && !isSelf(name) && !lit.includes(name)) lit.push(name);
  }
  if (lit.length === 1) {
    result.speaker = lit[0];
    result.strategy = "speaking-tile";
    return result;
  }
  if (lit.length > 1) {
    if (lastAuthor && lit.includes(lastAuthor)) {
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

  if (knownNames.size > 0) {
    let match: string | null = null;
    for (const region of regions) {
      for (const leaf of Array.from(region.querySelectorAll("span, div, p"))) {
        if (leaf.children.length !== 0) continue;
        const name = clean(leaf.textContent);
        if (name && knownNames.has(name)) match = name; // In DOM order, so the last wins.
      }
    }
    if (match) {
      result.speaker = match;
      result.strategy = "roster-caption";
      return result;
    }
  }

  for (const tile of tiles) {
    if (!marked(tile)) continue;
    const name = nameOf(tile);
    if (name && !isSelf(name)) {
      result.speaker = name;
      result.strategy = "speaking-tile";
      return result;
    }
  }
  return result;
}
