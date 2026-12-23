import { mastodonLength } from "./measure";
import type { NetworkFile } from "./types";

/** The software's own defaults; each server's are read on connect into the account's `limits`. */
export const mastodon: NetworkFile = {
  id: "mastodon",
  label: "Mastodon",
  kinds: ["profile"],
  connect: "oauth",
  limits: {
    text: { max: 500, count: "mastodon" },
    images: { max: 4, maxBytes: 16_777_216, types: ["image/jpeg", "image/png", "image/gif", "image/webp"], required: false },
    alt: { max: 1500 },
    link: "card_by_network",
    figures: ["favourites", "boosts", "replies", "quotes"],
    // The server's own limit, as a post.
    comment: { max: 500 },
    bestBy: "favourites",
  },
  measure: (text, account) => mastodonLength(text, account?.limits),
  postUrl(remoteId, account) {
    const user = account.handle.replace(/^@/, "").split("@")[0];
    return `https://${account.server ?? ""}/@${user}/${remoteId}`;
  },
  figureWords: {
    favourites: { label: "Favourites", means: "People who marked it a favourite, as your server counts them." },
    boosts: { label: "Boosts", means: "People who boosted it to their followers, as your server counts them." },
    replies: { label: "Replies", means: "Replies your server knows of." },
    quotes: { label: "Quotes", means: "Posts that quote it (servers on Mastodon 4.5 and later)." },
  },
  noFigures: "As your server counts them: other servers may know of more. Mastodon gives no count of views.",
};
