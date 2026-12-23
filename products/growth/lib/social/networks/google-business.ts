import { utf16 } from "./measure";
import type { NetworkFile } from "./types";

/**
 * 1,500 characters, one picture, a video of at most 30 seconds (Upload-Post's pages). Google gives no figures for one
 * update.
 */
export const googleBusiness: NetworkFile = {
  id: "google_business",
  label: "Google Business Profile",
  kinds: ["page"],
  connect: "service",
  icon: "building-2",
  limits: {
    text: { max: 1500, count: "utf16" },
    images: { max: 1, maxBytes: 5_000_000, types: ["image/jpeg", "image/png"], required: false },
    alt: null,
    link: "address_in_text",
    figures: [],
    comment: { max: 0 },
    bestBy: null,
  },
  measure: (text) => utf16(text),
  postUrl: () => "",
  figureWords: {},
  noFigures: "Google gives no figures for a single update on a Business Profile.",
};
