import { codePoints } from "./measure";
import { wordsFor } from "./service-words";
import type { FigureId, NetworkFile } from "./types";

const FIGURES: FigureId[] = ["views", "likes", "comments", "shares"];

/**
 * Upload-Post says the 500 are UTF-8 bytes (unconfirmed), so Growth counts characters and the service has the last
 * word. 8 MB a picture and 1,000 characters of alt text are Growth's own ceilings.
 */
export const threads: NetworkFile = {
  id: "threads",
  label: "Threads",
  kinds: ["profile"],
  connect: "service",
  icon: "at-sign",
  limits: {
    text: { max: 500, count: "code_points" },
    images: { max: 20, maxBytes: 8_000_000, types: ["image/jpeg", "image/png"], required: false },
    alt: { max: 1000 },
    link: "card_by_network",
    figures: FIGURES,
    comment: { max: 500 },
    bestBy: "views",
    // Upload-Post's documented cap per account a day (/guides/rate-limits.md).
    postsPerDay: { max: 50, per: "account" },
  },
  measure: (text) => codePoints(text),
  postUrl: (_remoteId, account) => `https://www.threads.net/@${account.handle.replace(/^@/, "")}`,
  figureWords: wordsFor(FIGURES),
  noFigures: "Threads gives no count of saves.",
};
