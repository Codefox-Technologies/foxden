/**
 * Which access sections exist, in what order, and who may open them. No `icon`:
 * products map slug → icon locally so this stays UI-dependency-free.
 */

export interface AccessSection {
  slug: "people" | "organization" | "sharing";
  label: string;
  blurb: string;
  /** Members must not see it at all, rather than seeing it and being refused. */
  adminOnly: boolean;
}

/** Most-used first. `sharing` is ungated: members need the explanation; its control is admin-gated. */
export const ACCESS_SETTINGS_IA: readonly AccessSection[] = [
  {
    slug: "people",
    label: "People",
    blurb: "Who is in, and at which level",
    adminOnly: true,
  },
  {
    // The slug is the route and stays; the name a person reads is the suite's (`SETTINGS_PAGE_NAMES`).
    slug: "organization",
    label: "Company",
    blurb: "Name, domain and defaults",
    adminOnly: true,
  },
  {
    slug: "sharing",
    label: "Sharing",
    blurb: "Who can see what you create",
    adminOnly: false,
  },
];

/**
 * The three parts of every product's settings, in this order (product owner):
 *
 * - **You**: one person's own choices. Everyone sees it.
 * - **Workspace**: how this product is set up for the team. For the people who can manage it.
 * - **Server**: what belongs to the installation. It is managed in Admin when Admin is connected, so a product's
 *   own part is short: its updates, and the way to Admin.
 *
 * A part with nothing in it for the viewer is not drawn. A product with many workspace pages may keep finer
 * shelves of its own between You and Server (Fennec does); the first and the last are always these.
 */
export const SETTINGS_GROUPS = [
  { id: "you", label: "You", blurb: "Your own choices" },
  { id: "workspace", label: "Workspace", blurb: "How this product is set up for the team" },
  { id: "server", label: "Server", blurb: "What belongs to the installation" },
] as const;

export type SettingsGroupId = (typeof SETTINGS_GROUPS)[number]["id"];

/** One part's label, by id. */
export function settingsGroupLabel(id: SettingsGroupId): string {
  return SETTINGS_GROUPS.find((group) => group.id === id)!.label;
}

/**
 * What a product connected to Codefox Admin no longer draws for itself, and where each lives instead (a setting has
 * one home). Each field is the address of Admin's page, or null while the product keeps its own, which a product
 * running alone always does.
 *
 * - `people`: Admin manages people (`PEOPLE_MANAGED_BY=admin`), so the product has no People page.
 * - `company`: Admin holds the company's name and brand, so the product has no Company page.
 *
 * The Server part is not here (product owner): a product's own activity log, keys and background work
 * are the product's, and stay in its menu. Admin never leads into a product for them. Updates are the exception,
 * ruled later the same day: Admin updates and restarts every product from one page, so a connected product's
 * Updates row leaves its menu and its address leads to Admin.
 * Each product decides that from the address it already holds for Admin's server pages (`serverSetupUrl`).
 */
export interface SettingsInAdmin {
  people: string | null;
  company: string | null;
}

/** A product running alone: every page is its own. */
export const SETTINGS_IN_PRODUCT: SettingsInAdmin = { people: null, company: null };

/**
 * What the pages every product has are called, so nobody relearns the menu from one product to the next. A product
 * names only the pages it has; a page that exists in no other product keeps the product's own name.
 */
export const SETTINGS_PAGE_NAMES = {
  people: "People",
  company: "Company",
  sharing: "Sharing",
  updates: "Updates",
  activity: "Activity log",
  developers: "Developers",
} as const;
