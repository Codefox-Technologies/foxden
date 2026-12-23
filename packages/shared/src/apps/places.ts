/**
 * The suite's menu in places ("Customers"), not product names; a product's name stays at sign-in, on install and
 * in tool names. Nothing here says who may open what. Dependency-free.
 */

import type { AppId } from "../contracts/events.ts";

export interface SuitePlace {
  /** Its row's id: the app's, or its own for a page of an app that is listed by itself. */
  id: string;
  app: AppId;
  name: string;
  /** What is in it, in a few words. */
  line: string;
  /** The place it is drawn under when that one is listed too; without it, it is a place of its own. */
  within?: AppId;
  /** A page of the app instead of its start. */
  path?: string;
}

/**
 * Admin's `/today`, open to everyone who can sign in: it leads to the app that draws their day, else to Admin's side panel. Somebody without access to Admin has no Admin link, so
 * `grantedLinks` leaves them one of this id.
 */
export const TODAY_PLACE = "today";

/** In the menu's order; a place comes before what is within it. */
export const SUITE_PLACES: readonly SuitePlace[] = [
  { id: TODAY_PLACE, app: "management", name: "Today", line: "Your meetings and what is due", path: "/today" },
  { id: "fennec", app: "fennec", name: "Customers", line: "People and deals" },
  { id: "outreach", app: "growth", name: "Outreach", line: "Email sequences to prospects", within: "fennec", path: "/outreach" },
  { id: "growth", app: "growth", name: "Marketing", line: "Email, social, pages and ads" },
  {
    id: "pampas",
    app: "pampas",
    name: "Forms",
    line: "Forms and responses",
    within: "growth",
  },
  { id: "communications", app: "communications", name: "Support", line: "Conversations and answers" },
  { id: "recall", app: "recall", name: "Meetings", line: "Recordings and notes" },
  { id: "cape", app: "cape", name: "Phone", line: "Calls and follow-ups" },
  { id: "library", app: "library", name: "Documents", line: "Pages, files and rooms" },
  { id: "corsac", app: "corsac", name: "Signatures", line: "Send and sign documents", within: "library" },
  { id: "sechura", app: "sechura", name: "Work", line: "Boards and automations" },
  { id: "management", app: "management", name: "Settings", line: "People, sign-in and server" },
];

/** Null for an app that is no place, such as one outside the registry. */
export function placeOf(app: string): SuitePlace | null {
  return SUITE_PLACES.find((place) => place.id === app) ?? null;
}

/** The place's name, else the name the app came with. */
export function placeName(app: string, own: string): string {
  return placeOf(app)?.name ?? own;
}

/** What the menu needs of a link. */
interface Link {
  id: string;
  name: string;
  tagline: string;
  href: string;
  current: boolean;
}

/** `app` is the app it opens, `id` the row. */
export type PlaceRow<L extends Link> = L & { app: string };

export interface PlaceGroup<L extends Link> {
  id: string;
  rows: PlaceRow<L>[];
}

/**
 * In the places' order, then links that are no place, in the order they came. What belongs within a place that is
 * not listed stands alone.
 */
export function suitePlaces<L extends Link>(links: readonly L[]): PlaceGroup<L>[] {
  const groups: PlaceGroup<L>[] = [];
  for (const place of SUITE_PLACES) {
    const own = links.find((one) => one.id === place.id);
    const link = own ?? links.find((one) => one.id === place.app);
    if (!link) continue;
    const page = place.path !== undefined;
    if (place.id === TODAY_PLACE && links.some((one) => one.current && one.id === "sechura")) continue;
    const over = place.within && groups.find((group) => group.id === place.within);
    // A page within a place is a second way in, from there; the app that holds it has it in its own menu.
    if (page && place.within && (!over || link.current || !link.href)) continue;
    const row: PlaceRow<L> = {
      ...link,
      id: place.id,
      app: place.app,
      name: place.name,
      tagline: place.line,
      href: page && !own ? `${link.href.replace(/\/+$/, "")}${place.path}` : link.href,
      // Being in the app is not being on this page of it.
      current: link.current && !page,
    };
    if (over) over.rows.push(row);
    else groups.push({ id: place.id, rows: [row] });
  }
  for (const link of links) {
    if (!placeOf(link.id)) groups.push({ id: link.id, rows: [{ ...link, app: link.id }] });
  }
  return groups;
}
