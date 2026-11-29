// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { readActiveSpeaker, SPEAKER_SELECTORS } from "./meetSpeaker.js";

/**
 * These fixtures reconstruct the Google Meet caption + tile DOM the bot scrapes.
 * They exist to catch the exact class of failure that made every transcript line
 * read "Speaker": the reader returning null because it keyed off the wrong thing.
 * The structural shapes (a caption region with a name badge next to spoken text;
 * a participant tile carrying [data-participant-id] + a name element; a highlighted
 * "speaking" tile) are what stay stable across Meet builds — the volatile class
 * names live in SPEAKER_SELECTORS so a churn is a one-line update here + there.
 */

function render(html: string): void {
  document.body.innerHTML = html;
}

afterEach(() => {
  document.body.innerHTML = "";
});

/**
 * A participant tile. The name lives in an obfuscated-class span (`.zWGUib`,
 * which `[class*="name"]` deliberately does NOT match) AND in a hover tooltip —
 * the tooltip being the more stable cross-build signal the reader leans on.
 */
function tile(name: string, opts: { speaking?: boolean } = {}): string {
  return `
    <div data-participant-id="p-${name.replace(/\s+/g, "")}">
      ${opts.speaking ? '<div class="IisKdb speaking"></div>' : ""}
      <div class="zWGUib" data-tooltip="${name}">${name}</div>
    </div>`;
}

/** A caption line: Google's name badge + the spoken text, inside the region. */
function captionLine(name: string, text: string): string {
  return `
    <div class="nMcdL">
      <div class="KcIKyf">
        <img class="r6DyN" />
        <div class="NWpY1d">${name}</div>
      </div>
      <div jsname="tgaKEf" class="bh44bd VbkSUe">${text}</div>
    </div>`;
}

function captionRegion(inner: string): string {
  return `<div role="region" aria-label="Captions" aria-live="polite">${inner}</div>`;
}

describe("readActiveSpeaker", () => {
  it("returns the LAST caption badge as the current speaker (primary path)", () => {
    render(
      tile("Alice Chen") +
        tile("Bob Ng") +
        captionRegion(captionLine("Alice Chen", "hey everyone") + captionLine("Bob Ng", "thanks alice")),
    );
    const read = readActiveSpeaker(SPEAKER_SELECTORS);
    expect(read.speaker).toBe("Bob Ng");
    expect(read.strategy).toBe("badge");
    expect(read.regionFound).toBe(true);
    expect(read.badgeCount).toBe(2);
  });

  it("reads the badge even when the tile roster can't be enumerated (the prod bug)", () => {
    // No [data-participant-id] tiles at all — the old code skipped captions
    // entirely in this state and every line fell back to "Speaker".
    render(captionRegion(captionLine("Priya Rao", "let's start")));
    const read = readActiveSpeaker(SPEAKER_SELECTORS);
    expect(read.speaker).toBe("Priya Rao");
    expect(read.strategy).toBe("badge");
    expect(read.tileCount).toBe(0);
    expect(read.rosterNameCount).toBe(0);
  });

  it("finds the caption region via aria-live when the aria-label is localized", () => {
    // Non-English build: aria-label is not "Captions", but it's still aria-live
    // and still carries the badge.
    render(
      `<div aria-live="polite" aria-label="Sous-titres">${captionLine("Dana", "bonjour")}</div>`,
    );
    const read = readActiveSpeaker(SPEAKER_SELECTORS);
    expect(read.speaker).toBe("Dana");
    expect(read.strategy).toBe("badge");
  });

  it("falls back to a roster-name leaf inside the region when the badge class churned", () => {
    // Badge renamed to something we don't match, but the roster tiles still read,
    // so the name still appears as a leaf next to the spoken text.
    const region = `
      <div role="region" aria-label="Captions" aria-live="polite">
        <div class="nMcdL">
          <div class="RENAMED-badge"><div>Marco</div></div>
          <div jsname="tgaKEf">this is a whole sentence of spoken words</div>
        </div>
      </div>`;
    render(tile("Marco") + tile("Alice Chen") + region);
    const read = readActiveSpeaker(SPEAKER_SELECTORS);
    expect(read.speaker).toBe("Marco");
    expect(read.strategy).toBe("roster-caption");
  });

  it("falls back to the highlighted speaking tile before captions are up", () => {
    render(tile("Alice Chen") + tile("Bob Ng", { speaking: true }));
    const read = readActiveSpeaker(SPEAKER_SELECTORS);
    expect(read.speaker).toBe("Bob Ng");
    expect(read.strategy).toBe("speaking-tile");
  });

  it("returns null with honest diagnostics when nothing resolves", () => {
    render("<div>totally unrelated page</div>");
    const read = readActiveSpeaker(SPEAKER_SELECTORS);
    expect(read.speaker).toBeNull();
    expect(read.strategy).toBe("none");
    expect(read.regionFound).toBe(false);
    expect(read.tileCount).toBe(0);
  });

  it("ignores an empty caption region (captions on, no one speaking yet)", () => {
    render(tile("Alice Chen") + captionRegion(""));
    const read = readActiveSpeaker(SPEAKER_SELECTORS);
    expect(read.speaker).toBeNull();
    expect(read.regionFound).toBe(true);
    expect(read.badgeCount).toBe(0);
  });
});
