import type { AreaNav, NavPage } from "./types";
import { HEAD } from "@/lib/brand/head";

/**
 * The paid area's place in the shell (`./types.ts`): Ads is a row of the Audience group after People (`../rail.ts`,
 * go-to key a), one page of audiences, conversions and ad accounts. Settings gains Ads (Workspace:
 * who may be sent, the question, the sync time) and Ad platforms (Server: the Zernio key that reaches every platform).
 */
const PAGES: NavPage[] = [
  { href: "/ads", label: "Ads", icon: "target" },
];

export const paidNav: AreaNav = {
  pages: PAGES,
  settings: [],
  about(pathname) {
    if (pathname === "/ads") return "Ads: your audiences, segments kept in step with your ad accounts, and your conversions, sign-ups and won deals told back to them, and the ad accounts themselves, which a manager connects, checks and disconnects. What the ads cost is on Results. Each says who it follows, where it goes, whether it is in step, and how many of the segment's people are sent. Who may be sent is your rule on Settings, Privacy: everyone who has not said no, by default.";
    if (/^\/ads\/adn_[^/]+$/.test(pathname)) return `An audience: choose the segment and the ad accounts, and the story says exactly who will be sent and why the rest are left out. Nothing is sent until a person who can manage ${HEAD.place} starts it.`;
    if (/^\/ads\/conversions\/acv_[^/]+$/.test(pathname)) return `A conversion: what counts, its value, and where each platform counts it. An event goes to a platform only when the person clicked its ad or may be sent by address. Nothing is sent until a person who can manage ${HEAD.place} starts it.`;
    return null;
  },
  crumbs(pathname) {
    if (pathname === "/ads") return [{ label: "Ads" }];
    if (/^\/ads\/conversions\/acv_[^/]+$/.test(pathname)) return [{ label: "Ads", href: "/ads" }, { label: "Conversion" }];
    if (/^\/ads\/adn_[^/]+$/.test(pathname)) return [{ label: "Ads", href: "/ads" }, { label: "Audience" }];
    return null;
  },
};
