import { utf16 } from "./measure";
import { wordsFor } from "./service-words";
import type { FigureId, NetworkFile } from "./types";

const FIGURES: FigureId[] = ["likes", "comments"];

/**
 * A post goes to a subreddit the account names (`u_<name>` is its own profile). The body's 40,000 is Reddit's own
 * cap, unconfirmed on the services' pages.
 */
export const reddit: NetworkFile = {
  id: "reddit",
  label: "Reddit",
  kinds: ["profile"],
  connect: "service",
  icon: "messages-square",
  limits: {
    text: { max: 40_000, count: "utf16" },
    images: { max: 20, maxBytes: 20_000_000, types: ["image/jpeg", "image/png", "image/gif"], required: false },
    title: { max: 300, required: true },
    place: "subreddit",
    alt: null,
    link: "address_in_text",
    figures: FIGURES,
    comment: { max: 10_000 },
    bestBy: "likes",
  },
  measure: (text) => utf16(text),
  postUrl: (remoteId) => `https://www.reddit.com/comments/${remoteId.replace(/^t3_/, "")}/`,
  figureWords: { ...wordsFor(FIGURES), likes: { label: "Score", means: "Upvotes less downvotes, as Reddit counts them." } },
  noFigures: "Reddit gives no count of views to the posting services.",
};
