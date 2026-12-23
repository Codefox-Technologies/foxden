/** No `icon`: products map slug to icon, so this stays free of UI imports. */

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
 * The parts of every product's settings, in this order. A part with nothing in it for the viewer is not drawn. A
 * product may keep finer shelves between You and Server, but those two stay first and last.
 */
export const SETTINGS_GROUPS = [
  { id: "you", label: "You", blurb: "Your own choices" },
  { id: "workspace", label: "Workspace", blurb: "How this product is set up for the team" },
  { id: "server", label: "Server", blurb: "What belongs to the installation" },
] as const;

export type SettingsGroupId = (typeof SETTINGS_GROUPS)[number]["id"];

export function settingsGroupLabel(id: SettingsGroupId): string {
  return SETTINGS_GROUPS.find((group) => group.id === id)!.label;
}

/**
 * What a connected product leaves to Admin: the address of Admin's page, or null while the product keeps its own.
 * - `people`: Admin manages people (`PEOPLE_MANAGED_BY=admin`).
 * - `company`: Admin holds the company's name and brand.
 * The product's own activity log, keys and background work stay in its menu. Updates follow `serverSetupUrl`.
 */
export interface SettingsInAdmin {
  people: string | null;
  company: string | null;
}

export const SETTINGS_IN_PRODUCT: SettingsInAdmin = { people: null, company: null };

/** The names of the pages every product has. A page no other product has keeps its own name. */
export const SETTINGS_PAGE_NAMES = {
  people: "People",
  company: "Company",
  sharing: "Sharing",
  updates: "Updates",
  activity: "Activity log",
  developers: "Developers",
} as const;
