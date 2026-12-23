import { HEAD } from "@/lib/brand/head";
import { DEAD_LINK } from "@/lib/public/dead-link";
import { waitingWords } from "@/lib/outward/words";

export const SHARE_SECTIONS = ["traffic", "pages", "places", "goals", "revenue"] as const;
export type ShareSection = (typeof SHARE_SECTIONS)[number];
export const SHARE_PERIODS = ["7d", "30d", "90d", "12m"] as const;
export type SharePeriod = (typeof SHARE_PERIODS)[number];
export const SHARE_ENDS = ["30d", "90d", "1y", "never"] as const;

export const SECTION_WORDS: Readonly<Record<ShareSection, string>> = {
  traffic: "Traffic",
  pages: "Pages",
  places: "Countries and devices",
  goals: "Actions",
  revenue: "Revenue by channel",
};
export const PERIOD_WORDS: Readonly<Record<SharePeriod, string>> = { "7d": "7 days", "30d": "30 days", "90d": "90 days", "12m": "12 months" };
// On a screen a waiting link says `waitingWords(decidesShare(...))` instead.
export const STATE_WORDS: Readonly<Record<string, string>> = { waiting: waitingWords(true), live: "Live", ended: "Ended", revoked: "Revoked" };

export function shareWhatWords(s: { sections: readonly string[]; periods: readonly string[]; reportIds?: readonly string[]; boardId?: string | null }): string {
  const riders = [...(s.reportIds?.length ? [s.reportIds.length === 1 ? "1 saved report" : `${s.reportIds.length} saved reports`] : []), ...(s.boardId ? ["the reports of a board"] : [])];
  const sections = [...s.sections.flatMap((x) => SECTION_WORDS[x as ShareSection] ?? []), ...riders].join(", ") || "Nothing";
  const periods = s.periods.map((p) => PERIOD_WORDS[p as SharePeriod] ?? p).join(", ");
  return `${sections}; over ${periods}`;
}

export const SHARE_REFUSE = {
  name: "A link's name is 1 to 80 characters (viewers never see it).",
  sections: `Choose what it shows: one or more of ${SHARE_SECTIONS.join(", ")}.`,
  revenue: `Only a person who can manage ${HEAD.name} shares revenue.`,
  periods: `Choose the periods viewers may pick: one or more of ${SHARE_PERIODS.join(", ")}.`,
  ends: `Say when it ends: ${SHARE_ENDS.join(", ")}.`,
  site: (id: string) => `There is no tracked site ${id}. list_tracked_sites names each one.`,
  viewSite: "This link keeps the filters it was made with, so its site cannot change: make a new link.",
  password: "A password is 12 to 256 characters.",
  notFound: (id: string) => `There is no shared link ${id}. list_results_shares names each one.`,
  over: "This link has ended or was revoked: make a new one.",
  stale: "This changed after you opened it. Read it again.",
  notWaiting: "This link does not wait for a person.",
  decide: `Only a person who can manage ${HEAD.name} releases a link that shares revenue.`,
  widenRevenue: `Only a person who can manage ${HEAD.name} shows more on a link that shares revenue.`,
  agent: "An assistant never releases what it asked for: a person does.",
  note: "Keep the note under 500 characters.",
  embedPassword: "A link inside your own website cannot have a password: the browser does not keep it inside another site. Choose one or the other.",
} as const;

export const SHARE_WORDS = {
  line: "Links anyone can open without signing in: a read-only page of Results in your brand.",
  readOnly: "Read only",
  ended: { title: DEAD_LINK.title, body: DEAD_LINK.body("shared") },
  unknown: { title: DEAD_LINK.title, body: DEAD_LINK.body("shared") },
  busy: { title: "This link is busy", body: "Try again later." },
  slow: { title: "This link is busy", body: "Wait a minute, and open it again." },
  password: { title: "This page has a password", body: "Type the password you were given." },
  wrong: "That password is not right.",
  tooMany: "Too many tries. Wait a minute, and try again.",
  closed: "This page's password form is closed until midnight UTC.",
  foot: (company: string) => `A read-only page of ${company}'s results. It never asks for anything but its password.`,
  under: "under 5",
  nothing: "This page has nothing to show now. Ask whoever sent it to you for a new link.",
  credit: "Credit is a model, not a fact.",
  madeTold: (link: string) => `Here is the link: ${link}. Copy it now: the password is never shown again.`,
  waitingTold: "It waits for a person before anyone can open it.",
} as const;
