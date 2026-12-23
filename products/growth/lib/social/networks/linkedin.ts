import { utf16 } from "./measure";
import type { NetworkFile } from "./types";

/**
 * The text limit (3,000) is the legacy UGC page's (unconfirmed for the Posts API). Under 36,152,320 pixels a picture;
 * no byte limit is published, so 8 MB is Growth's own ceiling. LinkedIn's terms keep page reporting data a year. 25
 * posts a day per account is Growth's own ceiling under "150 requests per member per day".
 */
export const linkedin: NetworkFile = {
  id: "linkedin",
  label: "LinkedIn",
  kinds: ["profile", "page"],
  connect: "oauth",
  limits: {
    text: { max: 3000, count: "utf16" },
    images: { max: 20, maxBytes: 8_000_000, types: ["image/jpeg", "image/png", "image/gif"], required: false },
    alt: { max: 4086 },
    link: "card_built",
    postsPerDay: { max: 25, per: "account" },
    figures: ["impressions", "members_reached", "reactions", "comments", "reposts", "clicks"],
    // Growth's own ceiling: no current LinkedIn page states one.
    comment: { max: 1250 },
    bestBy: "impressions",
    keepFiguresDays: 365,
  },
  measure: (text) => utf16(text),
  postUrl: (remoteId) => `https://www.linkedin.com/feed/update/${remoteId}/`,
  figureWords: {
    impressions: { label: "Impressions", means: "Times the post was shown, counting the same member more than once." },
    members_reached: { label: "Members reached", means: "Members it was shown to (LinkedIn's unique impressions)." },
    reactions: { label: "Reactions", means: "Reactions of every kind: LinkedIn calls every reaction a like here." },
    comments: { label: "Comments", means: "Comments on the post." },
    reposts: { label: "Reposts", means: "Times it was shared." },
    clicks: { label: "Clicks", means: "Clicks on the post, its link or the page's name." },
  },
  noFigures: "LinkedIn gives apps no figures for posts on a personal profile.",
};

/**
 * The Posts API's `commentary`: `| { } @ [ ] ( ) < > \ * _ ~` are escaped with a backslash, or LinkedIn cuts the text
 * or reads them as mentions; `#` is escaped unless it starts a hashtag.
 */
export function littleText(text: string): string {
  return text.replace(/[|{}@[\]()<>\\*_~]/g, (c) => `\\${c}`).replace(/#/g, (c, at: number, all: string) => (/[\p{L}\p{N}_]/u.test(all[at + 1] ?? "") && (at === 0 || /\s/.test(all[at - 1]!)) ? c : `\\${c}`));
}
