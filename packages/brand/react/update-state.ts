/** What the banner does on this visit, given the build the person last saw and the build serving now. */
export type BannerStep = "record" | "show" | "none";

/**
 * The first visit only records the build: "updated" would be a false claim to someone who has never seen this
 * install. After that the banner shows once per new build, until it is dismissed. The value compared is the git
 * SHA `/api/health` reports as `version`, the only field that cannot disagree with what the box is serving.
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

export { stampFromHealth } from "../../shared/src/updates/build-stamp";
