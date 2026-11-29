import { SERVER_SETUP_COPY, SETTINGS_GROUPS, SETTINGS_PAGE_NAMES, type SettingsGroupId, type SettingsInAdmin } from "@codefox/shared/access";

/**
 * Settings' pages, once: which part each belongs to, what it is called, the one line that says its job, and who is
 * shown it. The home page's index, the side list and each page's own heading all read this, so they cannot disagree.
 *
 * The parts and their order are the suite's (`SETTINGS_GROUPS`: You, Workspace, Server; product owner),
 * and so are the names of the pages every product has (`SETTINGS_PAGE_NAMES`).
 * A part with nothing in it for the viewer is not drawn. A setting has one home: what Foxden Admin
 * manages is a row that leads to Admin, never a second page here.
 *
 * - People: Admin's while it manages people (`SettingsInAdmin.people`).
 * - Company: Library keeps it, for everyone's notification defaults are its own; the row would lead to Admin if
 *   `SettingsInAdmin.company` were ever an address.
 * - Email and Updates: the server's. A Library running alone draws them; connected, Admin shows every product's
 *   server setup and updates on one page, so they give way to one row that leads there (`serverSetupUrl`).
 * - Connections: the connections between products are the server's (the ruling's section 1), so it is in the Server
 *   part; what it holds is Library's own (who manages Fennec's spaces, which records a page may link to), so it stays,
 *   connected or not, beside the row to Admin.
 */
export type SettingsPageId =
  | "account"
  | "notifications"
  | "ai-sessions"
  | "people"
  | "company"
  | "brand"
  | "space-types"
  | "templates"
  | "room-types"
  | "search"
  | "brain"
  | "connections"
  | "setup"
  | "email"
  | "updates"
  | "server";

export interface SettingsPage {
  id: SettingsPageId;
  group: SettingsGroupId;
  href: string;
  label: string;
  /** One line: what the page is for. The index's second line and the page's own sentence. */
  blurb: string;
  /** Only for people who can manage Library. */
  manage: boolean;
  /** Drawn only while Library runs alone: connected, Admin's server page shows it for every product. */
  alone?: boolean;
}

/** The home of Settings: the index of every page the viewer has. */
export const SETTINGS_HOME = "/settings";

const PAGES: readonly SettingsPage[] = [
  { id: "account", group: "you", href: "/settings/account", label: "Account", blurb: "Your name, and how you sign in.", manage: false },
  { id: "notifications", group: "you", href: "/settings/notifications", label: "Notifications", blurb: "What reaches you, where, and what you watch.", manage: false },
  { id: "ai-sessions", group: "you", href: "/settings/ai-sessions", label: "AI sessions", blurb: "What an AI wrote as you, and the way to undo it.", manage: false },
  { id: "people", group: "workspace", href: "/settings/people", label: SETTINGS_PAGE_NAMES.people, blurb: "Who can sign in, and what they can do.", manage: true },
  { id: "company", group: "workspace", href: "/settings/organisation", label: SETTINGS_PAGE_NAMES.company, blurb: "Your company's name, and the notifications everyone starts with until they choose.", manage: true },
  { id: "brand", group: "workspace", href: "/settings/brand", label: "Brand", blurb: "The name, logo and colour your PDFs wear.", manage: true },
  { id: "space-types", group: "workspace", href: "/settings/space-types", label: "Space types", blurb: "The kinds of space you keep, and what each may do.", manage: true },
  { id: "templates", group: "workspace", href: "/settings/templates", label: "Templates", blurb: "Pages a new page can start from.", manage: true },
  { id: "room-types", group: "workspace", href: "/settings/room-types", label: "Room types", blurb: "What a new room starts with.", manage: true },
  { id: "search", group: "workspace", href: "/settings/search", label: "Search and Ask", blurb: "Search by meaning, and answers written from your pages.", manage: true },
  { id: "brain", group: "workspace", href: "/settings/brain", label: "Brain", blurb: "The work Vulpes does on its own.", manage: true },
  { id: "setup", group: "workspace", href: "/settings/setup", label: "Setup file", blurb: "Everything chosen here as one file, to copy or put back.", manage: true },
  { id: "connections", group: "server", href: "/settings/connections", label: "Connections", blurb: "The other Foxden apps Vulpes works with.", manage: true },
  { id: "email", group: "server", href: "/settings/email", label: "Email", blurb: "Whether Vulpes can send mail, and a test message.", manage: true, alone: true },
  { id: "updates", group: "server", href: "/settings/updates", label: SETTINGS_PAGE_NAMES.updates, blurb: "The version running, and moving to a newer one.", manage: true, alone: true },
];

/** One page's facts, by id. */
export function settingsPage(id: Exclude<SettingsPageId, "server">): SettingsPage {
  return PAGES.find((page) => page.id === id)!;
}

export interface SettingsMenuRow {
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

/**
 * The menu one person is shown: the suite's three parts in order, each with the pages they have, and no part that
 * would be empty. `serverUrl` is Admin's page for the whole server while Admin is connected, else null. A row that
 * leads to Admin is drawn only for someone who can open it (`opensAdmin`, the suite's Owner): for a manager of Library
 * who is not one it would end at Admin's sign-in.
 */
export function settingsMenu({ manage, inAdmin, serverUrl, opensAdmin = true, hide = [] }: { manage: boolean; inAdmin: SettingsInAdmin; serverUrl: string | null; opensAdmin?: boolean; hide?: readonly SettingsPageId[] }): SettingsMenuGroup[] {
  const handed: Partial<Record<SettingsPageId, string | null>> = { people: inAdmin.people, company: inAdmin.company };
  const rows: SettingsMenuRow[] = PAGES.filter((page) => (manage || !page.manage) && !hide.includes(page.id) && !(serverUrl && page.alone) && (opensAdmin || !handed[page.id])).map((page) => {
    const admin = handed[page.id] ?? null;
    return { id: page.id, href: admin ?? page.href, label: page.label, blurb: admin ? "Managed in Foxden Admin, for every app." : page.blurb, inAdmin: admin !== null };
  });
  if (manage && serverUrl && opensAdmin) rows.push({ id: "server", href: serverUrl, label: "Server setup", blurb: "Sign-in, email, AI and updates, for every product.", inAdmin: true });
  const groupOf = (id: SettingsPageId): SettingsGroupId => (id === "server" ? "server" : settingsPage(id).group);
  return SETTINGS_GROUPS.map((group) => ({ id: group.id, label: group.label, blurb: group.blurb, rows: rows.filter((row) => groupOf(row.id) === group.id) })).filter((group) => group.rows.length > 0);
}

/** The link's words on the row that leads to Admin's server page (the suite's one wording). */
export const SERVER_ROW_LINK = SERVER_SETUP_COPY.link;
