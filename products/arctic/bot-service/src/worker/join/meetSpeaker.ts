/**
 * `readActiveSpeaker` runs inside the page, so keep it self-contained: it takes its selectors as data, and a
 * reference to module scope compiles fine and throws there.
 */

import { serializedPageCall } from "./pageEvaluate.js";

export interface SpeakerSelectors {
  /**
   * The caption badge with the speaker's name: an obfuscated class that Meet changes every few months. It needs
   * no roster; the roster fallback below covers a change until this is updated.
   */
  badgeSel: string;
  /** Tried in order. */
  regionSelectors: string[];
}

/** When Meet renames the badge, change `badgeSel` here. */
export const SPEAKER_SELECTORS: SpeakerSelectors = {
  badgeSel: ".NWpY1d, .xoMHSc",
  regionSelectors: ['[role="region"][aria-label*="caption" i]', ".a4cQT"],
};

/** Never pass `readActiveSpeaker` straight to Playwright: tsx can leave `__name` calls in it. */
export function meetSpeakerEvaluationSource(
  cfg: SpeakerSelectors
): string {
  return serializedPageCall(readActiveSpeaker, cfg);
}

type SpeakerStrategy = "badge" | "roster-caption" | "speaking-tile" | "none";

export interface SpeakerRead {
  /** Who is speaking now, or null when no signal resolved (→ "Speaker" fallback). */
  speaker: string | null;
  strategy: SpeakerStrategy;
  /** Counts only, never names. */
  regionFound: boolean;
  badgeCount: number;
  tileCount: number;
  rosterNameCount: number;
}

/**
 * Runs in the page. Most reliable first: the last caption badge (needs no roster), then the last caption text
 * that is a known name (survives a badge rename), then the highlighted tile (before captions are up).
 */
export function readActiveSpeaker(cfg: SpeakerSelectors): SpeakerRead {
  // Meet puts a tile's name in an attribute, a tooltip or a span with an obfuscated class, depending on the
  // build.
  const nameOfTile = (tile: Element): string | null => {
    const fromEl = (el: Element | null): string | null => {
      if (!el) return null;
      const attr = (
        el.getAttribute("data-self-name") ||
        el.getAttribute("data-name") ||
        el.getAttribute("data-tooltip") ||
        ""
      ).trim();
      if (attr) return attr;
      const txt = el.textContent ? el.textContent.trim() : "";
      return txt || null;
    };
    return (
      fromEl(tile.querySelector("[data-self-name]")) ||
      fromEl(tile.querySelector("[data-name]")) ||
      fromEl(tile.querySelector("[data-tooltip]")) ||
      fromEl(tile.querySelector('[class*="name" i]'))
    );
  };

  const tiles = Array.from(document.querySelectorAll("[data-participant-id]"));
  const rosterNames = new Set<string>();
  for (const t of tiles) {
    const n = nameOfTile(t);
    if (n) rosterNames.add(n);
  }

  // The strip is aria-live in every build, so this survives a renamed or translated label.
  const regionByRosterText = (lives: Element[]): Element | null => {
    if (rosterNames.size === 0) return null;
    for (const el of lives) {
      const txt = (el.textContent || "").trim();
      for (const name of rosterNames) {
        if (txt.length > name.length + 10 && txt.indexOf(name) !== -1) return el;
      }
    }
    return null;
  };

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
    if (!region) region = regionByRosterText(lives);
  }

  const result: SpeakerRead = {
    speaker: null,
    strategy: "none",
    regionFound: !!region,
    badgeCount: 0,
    tileCount: tiles.length,
    rosterNameCount: rosterNames.size,
  };

  if (region) {
    const badges = Array.from(region.querySelectorAll(cfg.badgeSel));
    result.badgeCount = badges.length;
    for (let i = badges.length - 1; i >= 0; i--) {
      const t = (badges[i].textContent || "").trim();
      if (t) {
        result.speaker = t;
        result.strategy = "badge";
        return result;
      }
    }
    if (rosterNames.size > 0) {
      const leaves = Array.from(region.querySelectorAll("span, div"));
      let match: string | null = null;
      for (const el of leaves) {
        if (el.children.length !== 0) continue;
        const t = (el.textContent || "").trim();
        if (t && rosterNames.has(t)) match = t; // In DOM order, so the last wins.
      }
      if (match) {
        result.speaker = match;
        result.strategy = "roster-caption";
        return result;
      }
    }
  }

  // "speaking" only, never "presenting": a screen share marks the presenter's tile the whole time.
  for (const tile of tiles) {
    if (tile.querySelector('[class*="speaking" i], [aria-label*="speaking" i]')) {
      const n = nameOfTile(tile);
      if (n) {
        result.speaker = n;
        result.strategy = "speaking-tile";
        return result;
      }
    }
  }

  return result;
}
