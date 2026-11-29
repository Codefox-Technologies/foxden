import type { SpeakerRead } from "./meetSpeaker.js";
import { serializedPageCall } from "./pageEvaluate.js";

/**
 * Zoom speaker attribution — who is talking, read off the web client's DOM.
 *
 * Split out of `zoom.ts` for the same reason `meetSpeaker.ts` was split out of
 * `meet.ts`: this is the part that silently breaks when the vendor reshuffles
 * its markup, and "every transcript line says Speaker" is what that looks like
 * from the outside. Here it is testable against jsdom fixtures instead of only
 * ever running blind inside a real browser on the VPS.
 *
 * `readZoomSpeaker` is SELF-CONTAINED: plain-data selectors in, no module
 * references, so `serializedPageCall` can ship its source into Chromium.
 */

export interface ZoomSpeakerSelectors {
  /** Live-caption / live-transcript containers, in the shapes Zoom ships. */
  captionRegion: string;
  /** The per-line author label inside a caption/transcript row. */
  captionAuthor: string;
  /** One caption/transcript row, used when the author is a child of the row. */
  captionItem: string;
  /** Video tiles (speaker view's active frame and gallery-view tiles). */
  tile: string;
  /** Where a tile keeps its participant name. */
  tileName: string;
  /** Tiles Zoom has marked as the current talker. */
  speakingTile: string;
  /** Class fragments Zoom adds to a tile (or its ring) while it is talking. */
  speakingClassFragments: string[];
  /**
   * The subset of the speaking markers that follow the audio: a tile's
   * talking ring. The speaker-view frame is excluded on purpose, because it
   * keeps the last talker through a silence and shows whoever is pinned or
   * spotlighted whether or not they are talking.
   */
  talkingTile: string;
  talkingClassFragments: string[];
  /**
   * Fallback caption container: any live region. Meet's ladder uses the same
   * `[aria-live]` net for when its caption selector goes stale, and it catches
   * a Zoom build that renamed every caption class at once.
   */
  liveRegion: string;
  /**
   * Live regions that are NOT captions and must never be read as such: the
   * chat list (a sender label there is exactly a roster name, so the
   * roster-caption step would name whoever last CHATTED) and the participants
   * panel. Guessed from the same BEM families as the chat/roster readers in
   * zoom.ts; unverified against a live client.
   */
  excludeRegion: string;
}

/**
 * Per-call context the page cannot know. Kept off `ZoomSpeakerSelectors` so
 * the selectors stay one static, reviewable constant.
 */
export interface ZoomSpeakerContext {
  /** The bot's display name. A muted notetaker is never the speaker, but Zoom
   *  puts its tile in the active-speaker frame when it is alone or just
   *  admitted, so without this every early line is attributed to the bot. */
  selfName?: string;
  /** Names the worker has already scraped off the roster (`noteRoster`).
   *  Speaker view renders one tile, so the tile roster alone is often too
   *  thin for the roster-caption step to match anyone. */
  rosterNames?: string[];
}

/**
 * Current known-good selectors. Zoom's web client uses semantic-ish BEM class
 * names rather than Meet's obfuscated ones, so `[class*=]` fragments survive a
 * build-hash churn that would break an exact-class match. Keep the fragments
 * SPECIFIC — a fragment as broad as "name" matches half the chat panel.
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

/** Exact self-contained expression evaluated in the Zoom page/frame. */
export function zoomSpeakerEvaluationSource(
  cfg: ZoomSpeakerSelectors,
  ctx: ZoomSpeakerContext = {},
): string {
  return serializedPageCall(readZoomSpeaker, { ...cfg, ...ctx });
}

/**
 * Read Zoom's best current speaker signal. Strategy ladder, most reliable
 * first:
 *   0. talking tile: the ONE tile whose talking ring is lit. It follows the
 *                      audio; the caption author lands a second or two late
 *                      and stays "last" through every silence, which filed the
 *                      opening words of each turn under the previous speaker.
 *                      Several lit tiles (overlap) take the caption author when
 *                      it is one of them, else read as no sample.
 *   1. badge         — the LAST caption/transcript author. That is Zoom's own
 *                      diarization label, and it is the only signal that
 *                      survives gallery view, pinning and spotlighting.
 *   2. roster-caption — the last leaf inside a caption region whose exact text
 *                      is a known participant name. Class-agnostic, exactly
 *                      Meet's step 2: it survives an author-class rename as
 *                      long as the roster still reads.
 *   3. speaking-tile — a tile Zoom marks as talking. Covers the window before
 *                      captions come up, and every call where the host has
 *                      live transcription switched off.
 *
 * The bot's own name (`selfName`) never resolves at any step.
 *
 * Keep it closure-free: production serializes this into Chromium.
 */
export function readZoomSpeaker(
  cfg: ZoomSpeakerSelectors & ZoomSpeakerContext,
): SpeakerRead {
  const clean = (value: string | null | undefined): string | null => {
    const name = (value || "").replace(/\s+/g, " ").trim();
    if (!name) return null;
    // Zoom suffixes its own labels onto tile names ("Ada Lovelace, muted") and
    // decorates the caption author with a colon.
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

  // The caption selectors match by class FRAGMENT, so a container and the rows
  // inside it can both match. Keep only the outermost matches, or every author
  // is counted once per ancestor that happened to match too.
  const outermost = (elements: Element[]): Element[] =>
    elements.filter(
      (element) => !elements.some((other) => other !== element && other.contains(element)),
    );
  const excluded = (element: Element): boolean =>
    element.matches(cfg.excludeRegion) || element.closest(cfg.excludeRegion) !== null;

  // The tile roster is read first because the live-region fallback and the
  // roster-caption step both need it.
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
    // Meet's fallback, for a build that renamed its caption classes: a live
    // region carrying an author node, else one whose text contains a known
    // name plus some words — a caption line, not a bare name label.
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
    // Some builds label the row rather than a child node ("Ada Lovelace says …").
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
        if (name && knownNames.has(name)) match = name; // DOM order: last wins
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
