import { isPathActive } from "@/packages/brand/react/rail-state";
import type { Area } from "@/lib/areas";
import { feedbackNav } from "./nav/feedback";
import { journeysNav } from "./nav/journeys";
import { pagesNav } from "./nav/pages";
import { socialNav } from "./nav/social";
import { studioNav } from "./nav/studio";
import { listeningNav } from "./nav/listening";
import { revenueNav } from "./nav/revenue";
import { blogNav } from "./nav/blog";
import { paidNav } from "./nav/paid";
import { emailsNav } from "./nav/emails";
import { deliveryNav } from "./nav/delivery";
import { scoringNav } from "./nav/scoring";
import { outboundNav } from "./nav/outbound";
import { reportsNav } from "./nav/reports";
import { plansNav } from "./nav/plans";
import type { AreaNav, NavPage, NavRow } from "./nav/types";

/**
 * Growth's rail: fourteen rows in three groups and the foot, as the design trial drew it (A+ in the den) with
 * the next round's rows in their places (the lead's ruling: Inbox, Revenue in Results, the blog a tab, Ads)
 * and round B's Outreach in Make (the round plan's "Outreach later gets its own row").
 *
 * | Group    | Rows (and the tabs under a row, its list pages)                                        |
 * | (top)    | Home; Campaigns; Inbox (Inbox, Listening); Calendar (Calendar, Posts);                |
 * |          | Results (Results, Website, Reports)                                                    |
 * | Make     | Emails (Emails, Templates);   Journeys; Pages and forms (Pages, Blog,  |
 * |          | Forms, Guides, Short links, On your site); Studio                                      |
 * | Audience | People (Contacts, Segments, Topics, Scores, Do not mail); Ads;  |
 * |          | Reviews                                                                                |
 * | (foot)   | Settings (and social accounts)                                                         |
 *
 * Round B adds (its foundation): the row Outreach in Make, after Journeys; Scores in People, after Topics.
 *
 * A row lights for every address under it (`owns`), so an old address keeps working and keeps its place. A row's
 * tabs are its list pages: the page head draws them under the title on those pages (`PageHead`). An area keeps its
 * pages in its own `./nav/<area>.ts`; this file says where each goes. Every go-to key is explicit, and none is `g`.
 */

/** An area with no page of its own in the shell: its settings are parts of Privacy and Writing. */
const NO_NAV: AreaNav = { pages: [], settings: [], about: () => null, crumbs: () => null };

/** Each area's place in the shell, once. */
export const AREA_NAV: Readonly<Record<Area, AreaNav>> = {
  journeys: journeysNav,
  pages: pagesNav,
  studio: studioNav,
  social: socialNav,
  feedback: feedbackNav,
  listening: listeningNav,
  revenue: revenueNav,
  blog: blogNav,
  paid: paidNav,
  emails: emailsNav,
  delivery: deliveryNav,
  // Its screens are Results' Website and Reports, whose words are in the two areas beside it.
  analytics: { pages: [], settings: [], about: () => null, crumbs: () => null },
  scoring: scoringNav,
  outbound: outboundNav,
  compliance: NO_NAV,
  languages: NO_NAV,
  reports: reportsNav,
  plans: plansNav,
};

/** A row of the rail with what it holds: the tabs under it (none for a row of one page) and the addresses it lights for. */
export interface RailSection {
  row: NavRow;
  /** Its list pages, drawn as tabs in the page head; the first is the row's own page. Empty for a row of one page. */
  tabs: NavPage[];
  /** The addresses the row lights for, each with every address under it. */
  owns: string[];
}

const page = (pages: NavPage[], href: string): NavPage => {
  const found = pages.find((p) => p.href === href);
  if (!found) throw new Error(`rail: no page ${href}`);
  return found;
};
const section = (row: NavRow, tabs: NavPage[], more: string[] = []): RailSection => ({
  row,
  tabs,
  owns: [...new Set([row.href, ...tabs.map((t) => t.href), ...more])],
});

const HOME = section({ href: "/", label: "Home", icon: "home", key: "h" }, []);
const INBOX = section({ ...page(listeningNav.pages, "/inbox"), key: "b" }, listeningNav.pages);
// Campaigns (the plans area, lib/plans) come first after Home.
const CAMPAIGNS = section({ ...page(plansNav.pages, "/plans"), key: "m" }, []);
const CALENDAR = section({ ...page(socialNav.pages, "/calendar"), key: "l" }, [page(socialNav.pages, "/calendar"), page(socialNav.pages, "/posts")]);
const RESULTS = section({ href: "/results", label: "Results", icon: "chart-column", key: "r" }, [
  page(revenueNav.pages, "/results"),
  page(revenueNav.pages, "/results/website"),
  page(reportsNav.pages, "/results/reports"),
]);
const EMAILS = section({ href: "/campaigns", label: "Emails", icon: "mail", key: "e" }, [
  { href: "/campaigns", label: "Emails", icon: "mail" },
  { href: "/templates", label: "Templates", icon: "layout-template" },
]);
const JOURNEYS = section({ ...page(journeysNav.pages, "/journeys"), key: "j" }, []);
// Round B's outbound: a row of its own, Outreach.
const OUTREACH = section({ href: "/outreach", label: "Outreach", icon: "send", key: "o" }, []);
const PAGES_AND_FORMS = section({ href: "/pages", label: "Pages and forms", icon: "layout", key: "p" }, [
  page(pagesNav.pages, "/pages"),
  page(blogNav.pages, "/blog"),
  { href: "/forms", label: "Forms", icon: "clipboard-list" },
  page(blogNav.pages, "/guides"),
  page(pagesNav.pages, "/links"),
  page(blogNav.pages, "/sites"),
]);
const STUDIO = section({ ...page(studioNav.pages, "/studio"), key: "w" }, []);
const PEOPLE = section({ href: "/contacts", label: "People", icon: "users", key: "c" }, [
  { href: "/contacts", label: "Contacts", icon: "contact-round" },
  { href: "/segments", label: "Segments", icon: "list-filter" },
  { href: "/topics", label: "Topics", icon: "list-checks" },
  ...scoringNav.pages,
  { href: "/do-not-mail", label: "Do not mail", icon: "ban" },
]);
const ADS = section({ href: "/ads", label: "Ads", icon: "target", key: "a" }, []);
const REVIEWS = section({ ...page(feedbackNav.pages, "/reviews"), key: "i" }, []);
// Social accounts are part of Settings (the design's ruling); its address stays /social/accounts.
const SETTINGS = section({ href: "/settings/sending", label: "Settings", icon: "sliders-horizontal", key: "s" }, [], ["/settings", "/social/accounts"]);

/** The rail's groups, in order: the last (Settings) sits at the rail's foot. */
export const RAIL: ReadonlyArray<{ label?: string; sections: RailSection[]; foot?: boolean }> = [
  { sections: [HOME, CAMPAIGNS, INBOX, CALENDAR, RESULTS] },
  { label: "Make", sections: [EMAILS, JOURNEYS, OUTREACH, PAGES_AND_FORMS, STUDIO] },
  { label: "Audience", sections: [PEOPLE, ADS, REVIEWS] },
  { sections: [SETTINGS], foot: true },
];

const SECTIONS = RAIL.flatMap((g) => g.sections);

/** The section the page at `pathname` belongs to: the one owning the longest address that matches, or null. */
export function sectionFor(pathname: string): RailSection | null {
  let best: { section: RailSection; length: number } | null = null;
  for (const s of SECTIONS) {
    for (const href of s.owns) {
      if (isPathActive(pathname, href) && (!best || href.length > best.length)) best = { section: s, length: href.length };
    }
  }
  return best?.section ?? null;
}

/** The tabs to draw in the page head at `pathname`: its section's, when the page is one of them (a list page), else none. */
export function tabsFor(pathname: string): Array<NavPage & { active: boolean }> {
  const s = sectionFor(pathname);
  const here = s?.tabs.find((t) => t.href === pathname);
  return s && here ? s.tabs.map((t) => ({ ...t, active: t === here })) : [];
}

export interface RailRow extends NavRow {
  active: boolean;
}
export interface RailGroupRows {
  label?: string;
  foot?: boolean;
  items: RailRow[];
}

/** The rail's groups for the page at `pathname`, each row marked active when the page is under it. */
export function railGroups(pathname: string): RailGroupRows[] {
  const current = sectionFor(pathname);
  return RAIL.map((g) => ({
    ...(g.label ? { label: g.label } : {}),
    ...(g.foot ? { foot: true } : {}),
    items: g.sections.map((s) => ({ ...s.row, active: s === current })),
  }));
}

/** Every page the palette offers by name: each row, then each tab that is not a row's own page. */
export function railPages(pathname: string): Array<NavPage & { key: string | false; active: boolean }> {
  const current = sectionFor(pathname);
  const rows = SECTIONS.map((s) => ({ ...s.row, active: s === current && pathname === s.row.href }));
  // A tab takes no go-to letter (`key: false`): the letters are the rows'.
  const tabs = SECTIONS.flatMap((s) => s.tabs.filter((t) => t.href !== s.row.href)).map((t) => ({ ...t, key: false as const, active: t.href === pathname }));
  return [...rows, ...tabs];
}

/**
 * The editors: the composer, a journey's live path and its editor and emails, the page builder, the email editor, the
 * blog's post editor, and an outreach sequence's editor. On these the rail folds to its icons (the library's `fold`), so
 * the work has the window, and the page draws `EditorHead`.
 */
const EDITORS = [
  /^\/blog\/[^/]+\/edit$/,
  /^\/posts\/[^/]+$/,
  /^\/journeys\/[^/]+$/,
  /^\/journeys\/[^/]+\/edit$/,
  /^\/journeys\/[^/]+\/emails\/[^/]+$/,
  /^\/pages\/[^/]+\/edit$/,
  /^\/templates\/[^/]+$/,
  /^\/campaigns\/[^/]+\/write$/,
  /^\/outreach\/[^/]+\/edit$/,
];
export function isEditor(pathname: string): boolean {
  return EDITORS.some((re) => re.test(pathname));
}

/** What Help says about an area's page, or null for one of release 1's. */
export function areaAbout(pathname: string): string | null {
  for (const nav of Object.values(AREA_NAV)) {
    const said = nav.about(pathname);
    if (said) return said;
  }
  return null;
}

/** The trail above an area's page, or null for one of release 1's. */
export function areaCrumbs(pathname: string): ReturnType<AreaNav["crumbs"]> {
  for (const nav of Object.values(AREA_NAV)) {
    const trail = nav.crumbs(pathname);
    if (trail) return trail;
  }
  return null;
}
