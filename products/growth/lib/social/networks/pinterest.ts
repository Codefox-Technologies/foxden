import { utf16 } from "./measure";
import { wordsFor } from "./service-words";
import type { FigureId, NetworkFile } from "./types";

const FIGURES: FigureId[] = ["impressions", "saves", "clicks"];

/**
 * The link is where the pin leads, never in the words. Up to 5 pictures is Upload-Post's carousel; Zernio and
 * Outstand take one.
 */
export const pinterest: NetworkFile = {
  id: "pinterest",
  label: "Pinterest",
  kinds: ["profile"],
  connect: "service",
  icon: "bookmark",
  limits: {
    text: { max: 800, count: "utf16" },
    images: { max: 5, maxBytes: 20_000_000, types: ["image/jpeg", "image/png"], required: true },
    title: { max: 100, required: false },
    place: "board",
    alt: { max: 500 },
    link: "destination",
    figures: FIGURES,
    comment: { max: 500 },
    bestBy: "impressions",
    // Upload-Post's documented cap per account a day (/guides/rate-limits.md).
    postsPerDay: { max: 20, per: "account" },
  },
  measure: (text) => utf16(text),
  postUrl: (remoteId) => `https://www.pinterest.com/pin/${remoteId}/`,
  figureWords: wordsFor(FIGURES),
  noFigures: "Pinterest gives no count of comments to the posting services.",
};
