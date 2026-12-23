import { SETTINGS_GROUPS, SETTINGS_PAGE_NAMES, type SettingsGroupId, type SettingsInAdmin } from "@codefox/shared/access";
import { settingsMenu as menuOf, type SettingsHeldBy } from "@/packages/brand/react/settings-menu";

/**
 * Settings' pages, once: which part each belongs to, what it is called, the one line that says its job, and who is
 * shown it. The side list and each page's own heading both read this, so they cannot disagree.
 *
 * The parts and their order are the suite's (`SETTINGS_GROUPS`: You, Workspace, Server; product owner),
 * and so are the names of the pages every product has (`SETTINGS_PAGE_NAMES`).
 * A part with nothing in it for the viewer is not drawn. A setting has one home: what Foxden Admin
 * manages is a row that leads to Admin, never a second page here.
 *
 * - People: Admin's while it manages people (`SettingsInAdmin.people`).
 * - Company: its name and brand. Admin's while it is connected (`SettingsInAdmin.company`); what Library's PDFs wear
 *   over the company's brand is then Library's own page, under the name Brand, at the same address.
 * - Account: Admin's profile page while connected, for a person with no Library password to change.
 * - Updates: the server's. A Library running alone draws it; connected, Admin shows every product's server setup and
 *   updates on one page, so it gives way to one row that leads there (`serverSetupUrl`).
 * - Connections: the connections between products are the server's (the ruling's section 1), so it is in the Server
 *   part; what it holds is Library's own (who manages Fennec's spaces, which records a page may link to), so it stays,
 *   connected or not, beside the row to Admin.
 */
export type SettingsPageId = "account" | "people" | "company" | "brand" | "space-types" | "ai" | "connections" | "updates" | "server";

export interface SettingsPage {
  id: SettingsPageId;
  group: SettingsGroupId;
  href: string;
  label: string;
  /** One line: what the page is for. The page's own sentence, and its row's title. */
  blurb: string;
  /** Only for people who can manage Library. */
  manage: boolean;
  /** Drawn only while Library runs alone: connected, Admin's server page shows it for every product. */
  alone?: boolean;
}

/** Where Settings opens: `app/(app)/settings/route.ts` leads on to the first page this person has. */
export const SETTINGS_HOME = "/settings";

/** The first page of Settings somebody has: a manager's is the company's, anybody else's their own account. */
export const firstSettingsPage = (manage: boolean) => (manage ? "/settings/organisation" : "/settings/account");

const PAGES: readonly SettingsPage[] = [
  { id: "account", group: "you", href: "/settings/account", label: "Account", blurb: "Your name, and how you sign in.", manage: false },
  { id: "people", group: "workspace", href: "/settings/people", label: SETTINGS_PAGE_NAMES.people, blurb: "Who can sign in, and what they can do.", manage: true },
  { id: "company", group: "workspace", href: "/settings/organisation", label: SETTINGS_PAGE_NAMES.company, blurb: "Your company's name, and the logo and colour your PDFs and rooms wear.", manage: true },
  { id: "brand", group: "workspace", href: "/settings/organisation", label: "Brand", blurb: "The name, logo and colour your PDFs wear.", manage: true },
  { id: "space-types", group: "workspace", href: "/settings/space-types", label: "Space types", blurb: "The kinds of space you keep, and what each may do.", manage: true },
  { id: "ai", group: "workspace", href: "/settings/ai", label: "AI", blurb: "What AI reads and writes here on its own.", manage: true },
  { id: "connections", group: "server", href: "/settings/connections", label: "Connections", blurb: "The other Foxden apps Vulpes works with.", manage: true },
  { id: "updates", group: "server", href: "/settings/updates", label: SETTINGS_PAGE_NAMES.updates, blurb: "The version running, and moving to a newer one.", manage: true, alone: true },
];

/** One page's facts, by id. */
export function settingsPage(id: Exclude<SettingsPageId, "server">): SettingsPage {
  return PAGES.find((page) => page.id === id)!;
}

interface SettingsMenuRow {
  id: SettingsPageId;
  href: string;
  label: string;
  blurb: string;
  /** The row leads to Foxden Admin, which manages this for every product. */
  inAdmin: boolean;
}

export interface SettingsMenuGroup {
  id: SettingsGroupId;
  label: string;
  blurb: string;
  rows: SettingsMenuRow[];
}

/** Which of Admin's pages holds a page while connected. */
const HELD_BY: Partial<Record<SettingsPageId, SettingsHeldBy>> = { account: "profile", people: "people", company: "company" };

/**
 * The menu one person is shown, by the library's rules (`settingsMenu`): the suite's three parts in order, each with
 * the pages they have, and no part that would be empty. `serverUrl` is Admin's page for the whole server while Admin
 * is connected, else null. A row that leads into Admin's console is drawn only for someone who can open it
 * (`opensAdmin`, the suite's Owner), People included: for a manager of Library who is not one it
 * would end at Admin's sign-in. Brand is a row only while Company is Admin's: alone, it is part of Company.
 */
export function settingsMenu({ manage, inAdmin, serverUrl, profileUrl, opensAdmin }: { manage: boolean; inAdmin: SettingsInAdmin; serverUrl: string | null; profileUrl: string | null; opensAdmin: boolean }): SettingsMenuGroup[] {
  const pages = PAGES.filter((page) => page.id !== "brand" || inAdmin.company !== null).map((page) => ({ ...page, adminHolds: HELD_BY[page.id] }));
  return menuOf({ pages, manage, inAdmin, serverUrl, profileUrl, opensAdmin }).map((group) => {
    const part = SETTINGS_GROUPS.find((g) => g.id === group.id)!;
    return {
      id: part.id,
      label: part.label,
      blurb: part.blurb,
      rows: group.items.map((item) => ({ id: item["data-page"] as SettingsPageId, href: item.href, label: item.label, blurb: item.title ?? "", inAdmin: item.inAdmin === true })),
    };
  });
}
