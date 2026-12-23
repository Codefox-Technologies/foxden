import { isEditor } from "./rail";

/**
 * What each signed-in page looks like while it is read, by its route, so the head does not move when the page
 * lands. A page whose title never changes names it here; when a page's head or body changes, change its row in the
 * same change.
 */
export interface LoadingShape {
  shape: "list" | "cards" | "record" | "form" | "settings" | "results" | "calendar" | "editor" | "conversation" | "preview" | "home" | "sections" | "timeline" | "choices" | "studio";
  /** The page's head, an editor's slim bar, or neither; a page's head when left out. */
  head?: "page" | "editor" | "none";
  /** The heading, when it is the same on every visit. */
  title?: string;
  /**
   * Whether the head has a description line. Left out: a page has one, and a settings page (and anything under
   * Settings) has none, as their heads draw them. `1`: a sentence short enough for one line on a phone too; `2`: one
   * that runs to two lines in a laptop's column.
   */
  desc?: boolean | 1 | 2;
  /**
   * More of the head under its description, as the page draws it in `PageHead`'s `band`: a plan's goal meter, or a
   * line of words (the practice AI's note). Drawn until the page has been seen without one (`PageHead` remembers).
   */
  band?: "meter" | "line";
  /** An overview's figures (Home, Studio, Results), or a record's band of facts; a list draws none. */
  tiles?: number;
  /** A table's columns. */
  columns?: number;
  /** Two headed sections side by side under a results page's split, in place of a table (a sent campaign's clicks and opens). */
  pair?: boolean;
  /** The head's buttons. */
  actions?: number;
  /** The head's buttons' own widths, where they are not a button's (a period select, a segmented control). */
  actionWidths?: number[];
  /**
   * On a phone the head's first control stands beside the title, where the controls would take two rows under it
   * (Results' period beside its title, its credit model under them). `PageHead` reads it here for the page as well.
   */
  beside?: boolean;
  /** A card above the table or the grid; `waiting`, what waits for a person beside the next to go (Campaigns). */
  lead?: boolean | "waiting";
  /** A list whose rows each have a pick box before them. */
  pick?: boolean;
  /** A filter row: inside a list's table frame, as the lists draw it; above the body elsewhere. */
  filters?: boolean;
  composition?: "collection" | "overview" | "record" | "workspace";
  /** The body runs the window's width. */
  wide?: boolean;
  /**
   * A page of headed sections on its ground (`shape: "sections"`), in the page's order: a chart, a table of so many
   * columns, or a grid of quotes; `tools` where the section draws a filter row under its head. A table is on the ground
   * unless `framed` (the library's frame round it), with `view` where its head ends in a view switch. Two parts have
   * no heading: `line`, a sentence on the ground, and `rows`, ruled rows on the ground (Topics).
   */
  sections?: ReadonlyArray<
    | { kind: "chart" | "quotes"; tools?: boolean }
    | { kind: "table"; columns: number; rows?: number; framed?: boolean; view?: boolean }
    | { kind: "line" }
    | { kind: "rows"; rows?: number }
  >;
}

export const LOADING_SHAPES: Readonly<Record<string, LoadingShape>> = {
  "/": { shape: "home", title: "Home", actions: 1 },
  "/ads": { shape: "list", title: "Ads", columns: 5, actions: 2, filters: true },
  "/ads/[id]": { shape: "record", actions: 1, lead: true, composition: "record" },
  "/ads/conversions/[id]": { shape: "record", columns: 3, actions: 2, lead: true, composition: "record" },
  "/blog": { shape: "list", title: "Blog", columns: 6, actions: 2, filters: true },
  "/blog/[id]": { shape: "record", actions: 4, composition: "record" },
  "/blog/[id]/edit": { shape: "editor", head: "editor" },
  "/blog/settings": { shape: "settings", title: "Blog settings" },
  "/calendar": { shape: "calendar", actions: 4, filters: true, wide: true },
  "/campaigns": { shape: "list", title: "Emails", columns: 4, actions: 1, actionWidths: [140], lead: "waiting", filters: true },
  "/campaigns/[id]": { shape: "results", desc: false, pair: true, actions: 2, actionWidths: [160, 82], composition: "record" },
  "/campaigns/[id]/write": { shape: "editor", head: "editor" },
  "/contacts": { shape: "list", title: "Contacts", columns: 5, pick: true, actions: 3, actionWidths: [92, 90, 133], filters: true },
  "/contacts/[id]": { shape: "record", actions: 4, lead: true, composition: "record" },
  "/contacts/imports/[id]": { shape: "record", columns: 1, composition: "workspace" },
  "/do-not-mail": { shape: "list", title: "Do not mail", columns: 4, actions: 1, filters: true },
  "/forms": { shape: "list", title: "Forms", columns: 4, actions: 2, filters: true },
  "/forms/[id]": { shape: "form", actions: 2 },
  "/guides": { shape: "list", title: "Guides", columns: 5, actions: 1, filters: true },
  "/guides/[id]": { shape: "form", actions: 1 },
  "/inbox": { shape: "record", title: "Inbox", actions: 2, actionWidths: [290, 74] },
  "/journeys": { shape: "list", title: "Journeys", columns: 6, actions: 1, lead: true, filters: true },
  "/journeys/[id]": { shape: "editor", head: "editor" },
  "/journeys/[id]/edit": { shape: "editor", head: "editor" },
  "/journeys/[id]/emails/[stepId]": { shape: "editor", head: "editor" },
  "/links": { shape: "list", title: "Short links", columns: 5, actions: 1, filters: true },
  "/links/[id]": { shape: "record", actions: 1, lead: true, composition: "record" },
  "/listening": { shape: "record", title: "Listening", actions: 2, actionWidths: [184, 74] },
  "/outreach": { shape: "list", title: "Outreach", columns: 6, actions: 1, lead: "waiting", filters: true },
  "/outreach/[id]": { shape: "record", actions: 5, composition: "record" },
  "/outreach/[id]/add": { shape: "list", title: "Add people", columns: 2, pick: true, composition: "record" },
  "/outreach/[id]/edit": { shape: "editor", head: "editor" },
  "/pages": { shape: "cards", title: "Pages", actions: 2, filters: true },
  "/pages/[id]": { shape: "record", actions: 3, composition: "record" },
  "/pages/[id]/edit": { shape: "editor", head: "editor" },
  "/plans": { shape: "timeline", title: "Campaigns", actions: 1, filters: true },
  "/plans/[id]": { shape: "timeline", actions: 2, actionWidths: [64, 36], band: "meter", tiles: 4, lead: true, composition: "record" },
  "/posts": { shape: "list", title: "Posts", columns: 4, actions: 3, lead: true, filters: true },
  "/posts/[id]": { shape: "editor", head: "editor" },
  "/posts/new": { shape: "editor", head: "editor" },
  "/results": { shape: "results", title: "Results", lead: true, columns: 5, actions: 2, actionWidths: [170, 250], beside: true },
  "/results/reports": { shape: "list", title: "Reports", columns: 4, actions: 1, filters: true },
  "/results/reports/[id]": { shape: "results", actions: 3, filters: true, composition: "record" },
  "/results/reports/mails/[id]": { shape: "record", columns: 3, actions: 4, composition: "record" },
  "/results/website": { shape: "results", title: "Website", tiles: 4, actions: 2, filters: true },
  "/review/[kind]/[id]": { shape: "preview", head: "none" },
  "/reviews": { shape: "sections", title: "Reviews", actions: 1, sections: [{ kind: "quotes", tools: true }, { kind: "table", columns: 3, rows: 4 }, { kind: "table", columns: 3, rows: 2 }] },
  "/reviews/testimonials/[id]": { shape: "record", actions: 1, composition: "record" },
  "/scores": { shape: "sections", title: "Scores", desc: 1, actions: 1, sections: [{ kind: "table", columns: 5 }, { kind: "table", columns: 4, rows: 3 }] },
  "/segments": { shape: "list", title: "Segments", columns: 3, actions: 1, filters: true },
  "/segments/[id]": { shape: "record", actions: 4, lead: true, filters: true, composition: "record" },
  "/segments/new": { shape: "form", title: "New segment", composition: "record", desc: false },
  "/settings/activity": { shape: "settings", title: "Activity log", columns: 2 },
  "/settings/connections": { shape: "settings", title: "Connections" },
  "/settings/connections/[id]": { shape: "settings", columns: 4, actions: 2, actionWidths: [118, 99] },
  "/settings/listening": { shape: "settings", title: "Listening" },
  "/settings/outreach": { shape: "settings", title: "Outreach" },
  "/settings/outreach/mailboxes/[id]": { shape: "settings" },
  "/settings/outreach/rules/[region]": { shape: "settings" },
  "/settings/people": { shape: "settings", title: "People", columns: 4, actions: 1, actionWidths: [144] },
  "/settings/privacy": { shape: "settings", title: "Privacy", lead: true },
  "/settings/privacy/[ref]": { shape: "settings", title: "A person's data", columns: 3 },
  "/settings/sending": { shape: "settings", title: "Sending", columns: 4, lead: true },
  "/settings/sending/services/[id]": { shape: "settings", columns: 2 },
  "/settings/studio": { shape: "settings", title: "Writing" },
  "/settings/tracking": { shape: "settings", title: "Websites", columns: 3, lead: true },
  "/settings/tracking/[id]": { shape: "settings", columns: 4, actions: 2, actionWidths: [126, 150] },
  "/settings/updates": { shape: "settings", title: "Updates" },
  "/sites": { shape: "list", title: "On your site", columns: 4, actions: 1, filters: true },
  "/sites/[id]": { shape: "record", actions: 2 },
  "/social/accounts": { shape: "settings", title: "Social accounts", actions: 2, columns: 3 },
  "/studio": { shape: "studio", title: "Studio", desc: 2, band: "line", composition: "overview" },
  "/studio/drafts/[id]": { shape: "preview", lead: true, composition: "record" },
  "/templates": { shape: "cards", title: "Templates", actions: 1, filters: true },
  "/templates/[id]": { shape: "editor", head: "editor", composition: "record" },
  "/topics": { shape: "sections", title: "Topics", desc: 1, actions: 1, actionWidths: [119], sections: [{ kind: "rows", rows: 6 }] },
};

// A named step before a `[placeholder]` at the same place, as the router itself chooses.
const PATTERNS = Object.keys(LOADING_SHAPES)
  .sort((a, b) => (a.replaceAll("[", "~") < b.replaceAll("[", "~") ? -1 : 1))
  .map((route) => ({ route, re: new RegExp(`^${route.replace(/\[[^\]]+\]/g, "[^/]+")}$`) }));

/** The route an address opens, or null for one this list does not know. */
export function routeOf(pathname: string): string | null {
  return PATTERNS.find((p) => p.re.test(pathname))?.route ?? null;
}

/** The shape of the page at `pathname`; a record's for an address this list does not know. */
export function loadingShapeFor(pathname: string): LoadingShape {
  const route = routeOf(pathname);
  return route ? LOADING_SHAPES[route]! : { shape: "record" };
}

/** Whether the shape's head draws a description bar (`desc`, else every page outside Settings). */
export function hasDescription(shape: LoadingShape, pathname: string): boolean {
  return Boolean(shape.desc ?? !(shape.shape === "settings" || /^\/settings(\/|$)/.test(pathname)));
}

/**
 * The page whose shape to draw at once when `href` is pressed on the page at `pathname`, or null to leave what is drawn
 * until the router moves: any signed-in page this list knows (another address may be a file, a public page or the
 * review drawer, which opens over the page), and never from an editor, whose unsaved work asks before it is left.
 */
export function opensAtOnce(href: string, pathname: string): string | null {
  const to = href.split(/[?#]/)[0]!;
  if (to === pathname || isEditor(pathname) || to.startsWith("/review/")) return null;
  return routeOf(to) ? to : null;
}
