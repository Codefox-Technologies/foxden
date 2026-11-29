/**
 * Google Meet speaker attribution — reading who is talking off the live-caption
 * strip. Split out of meet.ts so the DOM parsing (the part that silently breaks
 * when Meet reshuffles its markup, and the reason every transcript line read
 * "Speaker") is unit-tested against jsdom fixtures instead of only ever running
 * blind inside a real browser on the VPS.
 *
 * `readActiveSpeaker` is deliberately SELF-CONTAINED: it takes its selectors as a
 * plain-data argument and references nothing from module scope. Production wraps
 * its serialized source with `meetSpeakerEvaluationSource`; tests can also call
 * it directly against jsdom fixtures. Keep its body closure-free — imports or
 * module references compile fine but throw once evaluated inside the page.
 */

import { serializedPageCall } from "./pageEvaluate.js";

export interface SpeakerSelectors {
  /**
   * Google's caption speaker-name badge. These are obfuscated classes Meet
   * churns every few months (see RUNBOOK §5). The badge path is the PRIMARY,
   * roster-independent signal — Google's own diarization label — and the
   * roster-name fallback below covers a churn until the class is refreshed here.
   * Sourced from recall.ai's production Google Meet bot.
   */
  badgeSel: string;
  /** Container(s) that hold the live-caption lines. Tried in order. */
  regionSelectors: string[];
}

/** Current known-good selectors. Update `badgeSel` here (one place) when Meet
 *  renames the caption badge — everything else keys off the roster fallback. */
export const SPEAKER_SELECTORS: SpeakerSelectors = {
  badgeSel: ".NWpY1d, .xoMHSc",
  regionSelectors: ['[role="region"][aria-label*="caption" i]', ".a4cQT"],
};

/**
 * Exact source evaluated in Chromium. Do not pass `readActiveSpeaker` directly
 * to Playwright: tsx may leave module-scope `__name` calls in its serialized
 * body. `serializedPageCall` supplies that helper inside the page realm.
 */
export function meetSpeakerEvaluationSource(
  cfg: SpeakerSelectors
): string {
  return serializedPageCall(readActiveSpeaker, cfg);
}

export type SpeakerStrategy = "badge" | "roster-caption" | "speaking-tile" | "none";

export interface SpeakerRead {
  /** Who is speaking now, or null when no signal resolved (→ "Speaker" fallback). */
  speaker: string | null;
  /** Which path produced it — surfaced in the stuck-attribution diagnostic. */
  strategy: SpeakerStrategy;
  /** Diagnostics: COUNTS ONLY (never names) for the stuck-attribution log. */
  regionFound: boolean;
  badgeCount: number;
  tileCount: number;
  rosterNameCount: number;
}

/**
 * Read the active speaker from the Meet DOM. Runs in the PAGE context (or jsdom).
 * Strategy ladder, most reliable first:
 *   1. badge          — the LAST caption speaker badge = Google's own diarization
 *                       label. Roster-independent; immune to everything except a
 *                       badge-class rename. This is what was missing: the old code
 *                       refused to look at captions at all unless it could first
 *                       enumerate the tile roster, so a stale tile selector took
 *                       the caption path down with it.
 *   2. roster-caption — last leaf inside the caption region whose exact text is a
 *                       known participant name. Class-agnostic; covers a badge
 *                       rename as long as the tile roster still reads.
 *   3. speaking-tile  — the highlighted tile, for the window before captions are up.
 */
export function readActiveSpeaker(cfg: SpeakerSelectors): SpeakerRead {
  // Meet stashes a tile's name in different places across builds: as the value of
  // a marker attribute, in a hover tooltip, or as the text of a name span whose
  // class is obfuscated (e.g. `.zWGUib`, which `[class*="name"]` does NOT match).
  // Read attribute-or-text for each candidate so a class churn doesn't blind us.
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

  // The caption strip is aria-live in every build, so the fallbacks below survive
  // an aria-label rename or a non-English locale (where "Captions" is localized).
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
    // 1) Last speaker badge = current speaker.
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
    // 2) Class-agnostic: last leaf in the region whose exact text is a roster name.
    if (rosterNames.size > 0) {
      const leaves = Array.from(region.querySelectorAll("span, div"));
      let match: string | null = null;
      for (const el of leaves) {
        if (el.children.length !== 0) continue;
        const t = (el.textContent || "").trim();
        if (t && rosterNames.has(t)) match = t; // DOM order → last wins = current
      }
      if (match) {
        result.speaker = match;
        result.strategy = "roster-caption";
        return result;
      }
    }
  }

  // 3) Highlighted speaking tile (before captions are up). "speaking" only, NOT
  //    "presenting" — a screen-share marks the presenter's tile for the whole share.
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
