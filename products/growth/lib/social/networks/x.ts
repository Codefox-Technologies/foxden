import { xLength } from "./measure";
import { wordsFor } from "./service-words";
import type { FigureId, NetworkFile } from "./types";

const FIGURES: FigureId[] = ["impressions", "likes", "comments", "shares", "clicks"];

/**
 * 280 for an account without Premium, counted as X counts them (`xLength`). The picture and alt text limits are
 * Upload-Post's.
 */
export const X_REPLIES = ["everyone", "following", "mentioned", "subscribers", "verified"] as const;
export type XReplies = (typeof X_REPLIES)[number];
export const X_REPLY_WORDS: Record<XReplies, string> = {
  everyone: "Everyone",
  following: "People you follow",
  mentioned: "People mentioned in the post",
  subscribers: "Your subscribers",
  verified: "Verified accounts",
};

export const x: NetworkFile = {
  id: "x",
  label: "X",
  kinds: ["profile"],
  connect: "service",
  icon: "message-square-text",
  limits: {
    text: { max: 280, count: "x" },
    images: { max: 4, maxBytes: 5_000_000, types: ["image/jpeg", "image/png", "image/gif", "image/webp"], required: false },
    alt: { max: 1000 },
    link: "address_in_text",
    figures: FIGURES,
    comment: { max: 280 },
    bestBy: "impressions",
    // The lowest a service documents per account a day (Upload-Post's Basic, /guides/rate-limits.md): past it a post
    // waits for its turn instead of being refused.
    postsPerDay: { max: 10, per: "account" },
  },
  measure: (text) => xLength(text),
  postUrl: (remoteId) => `https://x.com/i/web/status/${remoteId}`,
  figureWords: wordsFor(FIGURES),
  noFigures: "X counts views only for some accounts.",
};
