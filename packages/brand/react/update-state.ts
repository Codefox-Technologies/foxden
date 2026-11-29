/**
 * The two decisions behind Updates that need no React: when the banner speaks, and what the panel says about the
 * build. Pure so `tests/updates.test.mjs` can run them without a DOM.
 */

import { builtSentence, type BuildStamp } from "../../shared/src/updates/build-stamp";

/** What the banner does on this visit, given the build the person last saw and the build serving now. */
export type BannerStep = "record" | "show" | "none";

/**
 * The first visit only records the build: someone who has never seen this install has nothing to compare against, and
 * "updated" would be a false claim. After that the banner shows once per new build, until it is dismissed. The value
 * compared is the git SHA `/api/health` reports as `version`, the only field that cannot disagree with what the box is
 * serving; what is shown is the release and when it was made.
 */
export function bannerStep(seen: string | null, current: string | null | undefined): BannerStep {
  if (!current) return "none";
  if (seen === null) return "record";
  return seen === current ? "none" : "show";
}

/** The localStorage key one product keeps "the build this person last saw" under. */
export function seenKey(product: string): string {
  return `${product}-seen-version`;
}

/** "Updated to version 0.2.0.139, released today at 11:45 AM", or null when the build carries no name at all. */
export function updatedSentence(stamp: BuildStamp, now?: Date): string | null {
  const s = builtSentence(stamp, now);
  return s ? `Updated to ${s}` : null;
}

export { stampFromHealth } from "../../shared/src/updates/build-stamp";
