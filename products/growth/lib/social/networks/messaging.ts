import { utf16 } from "./measure";
import type { NetworkFile } from "./types";

/**
 * None gives figures to the services. The numbers are Upload-Post's documented ones; Slack takes words only, through
 * its webhook.
 */
const chat = (id: "telegram" | "discord" | "slack", label: string, icon: string, text: number, pictures: number): NetworkFile => ({
  id,
  label,
  kinds: ["page"],
  connect: "service",
  icon,
  limits: {
    text: { max: text, count: "utf16" },
    images: { max: pictures, maxBytes: 10_000_000, types: pictures ? ["image/jpeg", "image/png", "image/gif"] : [], required: false },
    alt: null,
    link: "card_by_network",
    figures: [],
    comment: { max: 0 },
    bestBy: null,
  },
  measure: (t) => utf16(t),
  postUrl: () => "",
  figureWords: {},
  noFigures: `${label} gives no figures to the posting services.`,
});

export const telegram = chat("telegram", "Telegram", "plane", 4096, 10);
export const discord = chat("discord", "Discord", "headset", 2000, 10);
export const slack = chat("slack", "Slack", "hash", 40_000, 0);

/** Under pictures or a video a Telegram message's words are a caption. */
export const TELEGRAM_CAPTION_MAX = 1024;
