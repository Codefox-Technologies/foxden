import { utf16 } from "./measure";
import { wordsFor } from "./service-words";
import type { FigureId, NetworkFile } from "./types";

const FIGURES: FigureId[] = ["views", "likes", "comments", "shares"];

/**
 * Every post carries a video or pictures. 2,200 UTF-16 units; the numbers are Upload-Post's. A first comment's
 * ceiling is Growth's own.
 */
export const tiktok: NetworkFile = {
  id: "tiktok",
  label: "TikTok",
  kinds: ["profile"],
  connect: "service",
  icon: "audio-lines",
  limits: {
    text: { max: 2200, count: "utf16" },
    images: { max: 35, maxBytes: 20_000_000, types: ["image/jpeg", "image/webp"], required: true },
    title: { max: 90, required: false },
    alt: null,
    link: "not_clickable",
    figures: FIGURES,
    comment: { max: 150 },
    bestBy: "views",
    // Upload-Post's documented cap per account a day (/guides/rate-limits.md).
    postsPerDay: { max: 15, per: "account" },
  },
  measure: (text) => utf16(text),
  postUrl: (remoteId, account) => `https://www.tiktok.com/@${account.handle.replace(/^@/, "")}/video/${remoteId}`,
  figureWords: wordsFor(FIGURES),
  noFigures: "TikTok gives no count of saves to the posting services.",
};
