import { BY_HAND } from "../words";
import { utf16 } from "./measure";
import type { NetworkFile } from "./types";

/**
 * Posted to by hand only: Growth sends nothing there, so its limits are generous ceilings of Growth's own. Its name
 * is the account's `config.networkName`.
 */
export const other: NetworkFile = {
  id: "other",
  label: "Another network",
  kinds: ["profile", "page"],
  connect: "manual",
  icon: "globe",
  limits: {
    text: { max: 63_206, count: "utf16" },
    images: { max: 20, maxBytes: 20_000_000, types: ["image/jpeg", "image/png", "image/gif", "image/webp"], required: false },
    alt: { max: 4086 },
    link: "address_in_text",
    figures: [],
    comment: { max: 8000 },
    bestBy: null,
  },
  measure: (text) => utf16(text),
  postUrl: () => "",
  figureWords: {},
  noFigures: BY_HAND.noFigures,
};
