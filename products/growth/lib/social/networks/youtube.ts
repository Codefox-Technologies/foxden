import { utf16 } from "./measure";
import { wordsFor } from "./service-words";
import type { FigureId, NetworkFile } from "./types";

const FIGURES: FigureId[] = ["views", "likes", "comments"];

/** Every post is one video with a title. Growth holds the lower of the services' numbers. */
export const youtube: NetworkFile = {
  id: "youtube",
  label: "YouTube",
  kinds: ["profile"],
  connect: "service",
  icon: "monitor-play",
  limits: {
    text: { max: 5000, count: "utf16" },
    images: { max: 0, maxBytes: 0, types: [], required: true },
    title: { max: 100, required: true },
    alt: null,
    link: "address_in_text",
    figures: FIGURES,
    comment: { max: 10_000 },
    bestBy: "views",
    // Upload-Post's documented cap per account a day (/guides/rate-limits.md).
    postsPerDay: { max: 30, per: "account" },
  },
  measure: (text) => utf16(text),
  postUrl: (remoteId) => `https://www.youtube.com/watch?v=${remoteId}`,
  figureWords: wordsFor(FIGURES),
  noFigures: "YouTube gives no count of shares to the posting services.",
};
