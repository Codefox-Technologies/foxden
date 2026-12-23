import { utf16 } from "./measure";
import type { NetworkFile } from "./types";

/**
 * No current Meta page states a text limit (63,206 is the long-known one, unconfirmed); 10 photos and 1,000
 * characters of alt text are Growth's own ceilings.
 */
export const facebook: NetworkFile = {
  id: "facebook",
  label: "Facebook",
  kinds: ["page"],
  connect: "oauth_pages",
  limits: {
    text: { max: 63_206, count: "utf16" },
    images: { max: 10, maxBytes: 10_000_000, types: ["image/jpeg", "image/png", "image/gif"], required: false },
    alt: { max: 1000 },
    link: "card_by_network",
    figures: ["views", "unique_views", "reactions", "comments", "shares"],
    // Growth's own ceiling: no current Meta page states one.
    comment: { max: 8000 },
    bestBy: "views",
  },
  measure: (text) => utf16(text),
  postUrl: (remoteId) => `https://www.facebook.com/${remoteId}`,
  figureWords: {
    views: { label: "Views", means: "Views, as Meta counts them: a view is the post on screen, not someone reading it." },
    unique_views: { label: "Unique views", means: "People who had it on screen at least once." },
    reactions: { label: "Reactions", means: "Reactions of every kind." },
    comments: { label: "Comments", means: "Comments on the post." },
    shares: { label: "Shares", means: "Times it was shared." },
  },
  noFigures: "Views, as Meta counts them: a view is the post on screen, not someone reading it.",
};
