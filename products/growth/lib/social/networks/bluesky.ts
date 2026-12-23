import { graphemes } from "./measure";
import type { NetworkFile } from "./types";

/**
 * From the post lexicon (300 graphemes, 3,000 bytes) and the images lexicon (four pictures, each blob at most
 * 1,000,000 bytes). The 2,000 of alt text is the Bluesky app's own cap; the protocol has none.
 */
export const bluesky: NetworkFile = {
  id: "bluesky",
  label: "Bluesky",
  kinds: ["profile"],
  connect: "app_password",
  limits: {
    text: { max: 300, count: "graphemes", maxBytes: 3000 },
    images: { max: 4, maxBytes: 1_000_000, types: ["image/jpeg", "image/png"], required: false },
    alt: { max: 2000 },
    link: "card_built",
    figures: ["likes", "reposts", "replies", "quotes", "saves"],
    // The post lexicon's 300 graphemes.
    comment: { max: 300 },
    bestBy: "likes",
  },
  measure: (text) => graphemes(text),
  postUrl(remoteId, account) {
    const rkey = remoteId.split("/").pop() ?? "";
    return `https://bsky.app/profile/${account.handle.replace(/^@/, "")}/post/${rkey}`;
  },
  figureWords: {
    likes: { label: "Likes", means: "People who liked the post." },
    reposts: { label: "Reposts", means: "People who reposted it to their followers." },
    replies: { label: "Replies", means: "Replies to the post." },
    quotes: { label: "Quotes", means: "Posts that quote it." },
    saves: { label: "Saves", means: "People who saved it to read later." },
  },
  noFigures: "Bluesky gives no count of views.",
};
