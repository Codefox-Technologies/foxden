import { codePoints } from "./measure";
import type { NetworkFile } from "./types";

/**
 * Links are not clickable in a caption (unconfirmed), so the link is left out. 50 posts a day is the lower of Meta's
 * two numbers.
 */
export const instagram: NetworkFile = {
  id: "instagram",
  label: "Instagram",
  kinds: ["profile"],
  connect: "oauth_pages",
  limits: {
    text: { max: 2200, count: "code_points" },
    images: { max: 20, maxBytes: 8_000_000, types: ["image/jpeg"], required: true, ratio: { min: 0.8, max: 1.91 } },
    alt: { max: 1000 },
    link: "not_clickable",
    postsPerDay: { max: 50, per: "account" },
    figures: ["views", "reach", "likes", "comments", "saves", "shares"],
    // As the caption; unconfirmed for comments.
    comment: { max: 2200 },
    bestBy: "reach",
  },
  measure: (text) => codePoints(text),
  postUrl: (remoteId) => `https://www.instagram.com/p/${remoteId}/`,
  figureWords: {
    views: { label: "Views", means: "Times it was on screen, as Meta counts them." },
    reach: { label: "Reach", means: "Accounts it was shown to at least once." },
    likes: { label: "Likes", means: "Likes on the post." },
    comments: { label: "Comments", means: "Comments on the post." },
    saves: { label: "Saves", means: "People who saved it." },
    shares: { label: "Shares", means: "Times it was shared." },
  },
  noFigures: "Instagram's figures can be up to 48 hours late.",
};
