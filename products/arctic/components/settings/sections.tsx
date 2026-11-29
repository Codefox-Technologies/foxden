import { BookA, Bell, Bot, Building2, CalendarClock, Eye, History, Mail, Palette, RefreshCw, Server, SlidersHorizontal, Users } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
  ACCESS_SETTINGS_IA,
  SERVER_SETUP_COPY,
  SETTINGS_GROUPS,
  SETTINGS_IN_PRODUCT,
  SETTINGS_PAGE_NAMES,
  type AccessSection,
  type SettingsGroupId,
  type SettingsInAdmin,
} from "@codefox/shared/access";
import { CalendarPanel } from "./CalendarPanel";
import { DesktopNoticesPanel } from "./DesktopNoticesPanel";
import { RecapEmailPanel } from "./RecapEmailPanel";
import { PeoplePanel } from "./PeoplePanel";
import { OrganizationPanel } from "./OrganizationPanel";
import { SharingPanel } from "./SharingPanel";
import { GlossaryPanel } from "./GlossaryPanel";
import { IdentityPanel } from "./IdentityPanel";
import { SystemPanel } from "./SystemPanel";
import { SetupPointer } from "./SetupPointer";
import { UpdatesPanel } from "./UpdatesPanel";
import { OnboardingPanel } from "./OnboardingPanel";
import { ActivityLogPanel } from "./ActivityLogPanel";

/**
 * Arctic's settings pages, once: which part each belongs to, what it is called, the line that says its job, and
 * who is shown it. The rail's menu (`settingsMenu`), the router (`findSection`) and each page's heading all read
 * this, so they cannot disagree.
 *
 * The parts and their order are the suite's (`SETTINGS_GROUPS`: You, Workspace, Server; product owner),
 * and so are the names of the pages every product has (`SETTINGS_PAGE_NAMES`;
 * People, Company and Sharing come from `ACCESS_SETTINGS_IA` with their names, lines and gates). A part with nothing
 * in it for the viewer is not drawn. A setting has one home: what Codefox Admin manages is a row that leads to
 * Admin, never a second page here.
 *
 * - People: Admin's while it manages people (`SettingsInAdmin.people`, lib/in-admin.ts).
 * - Company: Arctic keeps it, for the default sharing of new meetings on it is Arctic's own; the name on it reads
 *   "Set in Admin" while Admin holds it.
 * - Server: Arctic's own setup check, Updates (kept while connected, until Admin can update Arctic; section 6 of
 *   the ruling), the activity log and the notetaker's accounts. Connected, a row leads to Admin's page for the
 *   whole server too (`serverSetupUrl`).
 */
export interface SettingsSection {
  slug: string;
  label: string;
  /** One line: what the page is for. The rail's tooltip and the palette's second line. */
  blurb: string;
  icon: LucideIcon;
  group: SettingsGroupId;
  Panel: () => React.ReactNode;
  /** Only for the people who can manage Arctic: never drawn for anyone else, rather than drawn and refused. */
  adminOnly?: boolean;
  /**
   * Reaches past the viewer's own workspace to the box itself. Hidden from a playground workspace admin who is not
   * one of its operators (lib/playground.ts); the API refuses them too.
   */
  installWide?: boolean;
  /** Retired slugs that still resolve here, so old links keep working. */
  aliases?: string[];
  /**
   * Cannot work on the Foxden playground (lib/playground.ts): no mail leaves it, a workspace is one person's own,
   * and the workspace's and notetaker's looks are fixed. Hidden there rather than shown and refused; the page 404s
   * too.
   */
  offInPlayground?: boolean;
}

/** People, Company and Sharing: the suite's access pages, each with the mark and panel Arctic draws for it. */
const ACCESS_PAGE: Record<AccessSection["slug"], { icon: LucideIcon; Panel: () => React.ReactNode }> = {
  people: { icon: Users, Panel: PeoplePanel },
  organization: { icon: Building2, Panel: OrganizationPanel },
  sharing: { icon: Eye, Panel: SharingPanel },
};

const ACCESS_SECTIONS: SettingsSection[] = ACCESS_SETTINGS_IA.map((s) => ({
  slug: s.slug,
  label: s.label,
  blurb: s.blurb,
  group: "workspace",
  adminOnly: s.adminOnly,
  ...ACCESS_PAGE[s.slug],
  // A playground workspace is one person's own: nobody to invite, nothing for a company to default.
  ...(s.slug === "sharing" ? {} : { offInPlayground: true }),
  // People, Company and Sharing were one "Workspace" page earlier; its bookmarks land on People.
  ...(s.slug === "people" ? { aliases: ["workspace"] } : {}),
}));

/**
 * Updates is the server's version and how it moves: where to see the whole server's setup (with Admin connected),
 * the notetaker fleet and the system's health, then the version this install runs. Install and System were pages of
 * their own until they merged here.
 */
function UpdatesPage() {
  return (
    <>
      <SetupPointer />
      <SystemPanel />
      <UpdatesPanel />
    </>
  );
}

export const SETTINGS_SECTIONS: SettingsSection[] = [
  {
    slug: "calendar",
    label: "Calendar connection",
    blurb: "Auto-join and sharing",
    icon: CalendarClock,
    group: "you",
    Panel: CalendarPanel,
    // The retired Account page (sign-in identity and the theme picker) lives in the rail's foot now; its old links
    // land here instead of 404ing.
    aliases: ["account"],
  },
  {
    slug: "notifications",
    label: "Notifications",
    blurb: "Your bell and desktop alerts",
    icon: Bell,
    group: "you",
    Panel: DesktopNoticesPanel,
  },
  {
    slug: "email",
    label: "Recap email",
    blurb: "A recap after each meeting",
    icon: Mail,
    group: "you",
    Panel: RecapEmailPanel,
    offInPlayground: true,
  },
  ...ACCESS_SECTIONS,
  {
    // What the workspace looks like: first the company's own logo, then the notetaker that acts on its behalf.
    slug: "branding",
    label: "Branding",
    blurb: "Your logo, and the notetaker in your calls",
    icon: Palette,
    group: "workspace",
    Panel: IdentityPanel,
    aliases: ["notetaker"],
    offInPlayground: true,
  },
  {
    // Members see it read-only (it explains a corrected word in their transcript); managers edit it.
    slug: "glossary",
    label: "Glossary",
    blurb: "Names and terms, spelled right in notes and transcripts",
    icon: BookA,
    group: "workspace",
    Panel: GlossaryPanel,
  },
  {
    slug: "setup",
    label: "Setup check",
    blurb: "Sign-in and your first transcript",
    icon: SlidersHorizontal,
    group: "server",
    Panel: OnboardingPanel,
    adminOnly: true,
    installWide: true,
  },
  {
    slug: "updates",
    label: SETTINGS_PAGE_NAMES.updates,
    blurb: "Version, notetaker fleet and system health",
    icon: RefreshCw,
    group: "server",
    Panel: UpdatesPage,
    adminOnly: true,
    installWide: true,
    aliases: ["install", "system"],
  },
  {
    // This workspace's own log (lib/activity.ts): a workspace's, not the box's, so a playground workspace's manager
    // sees their own.
    slug: "activity",
    label: SETTINGS_PAGE_NAMES.activity,
    blurb: "Who changed what in this workspace",
    icon: History,
    group: "server",
    Panel: ActivityLogPanel,
    adminOnly: true,
  },
];

/** Who is looking: their level, whether they reach the box itself, and whether this box is the playground. */
export interface SettingsViewer {
  role: "admin" | "member";
  installWide?: boolean;
  playground?: boolean;
}

/** The sections this viewer may open, in canonical order. */
export function sectionsFor({ role, installWide = true, playground = false }: SettingsViewer): SettingsSection[] {
  return SETTINGS_SECTIONS.filter(
    (s) => (!s.adminOnly || role === "admin") && (!s.installWide || installWide) && !(playground && s.offInPlayground),
  );
}

export interface SettingsMenuRow {
  /** The section's slug, or the row's own id for a row that is not a section (`connect`, `server`). */
  id: string;
  href: string;
  label: string;
  blurb: string;
  icon: LucideIcon;
  /** The row leads to Codefox Admin, which manages this for every product. */
  inAdmin: boolean;
}

export interface SettingsMenuGroup {
  id: SettingsGroupId;
  label: string;
  rows: SettingsMenuRow[];
}

const IN_ADMIN_BLURB = "Managed in Codefox Admin, for every product.";

/**
 * The menu one person is shown: the suite's three parts in order, each with the pages they have, and no part that
 * would be empty. `inAdmin` says which pages Admin holds (their rows lead there); `serverUrl` is Admin's page for
 * the whole server while Admin is connected, else null.
 */
export function settingsMenu(
  viewer: SettingsViewer,
  { inAdmin = SETTINGS_IN_PRODUCT, serverUrl = null }: { inAdmin?: SettingsInAdmin; serverUrl?: string | null } = {},
): SettingsMenuGroup[] {
  const handed: Record<string, string | null> = { people: inAdmin.people, organization: inAdmin.company };
  const rows: (SettingsMenuRow & { group: SettingsGroupId })[] = sectionsFor(viewer).map((s) => {
    const admin = handed[s.slug] ?? null;
    return {
      id: s.slug,
      group: s.group,
      href: admin ?? `/settings/${s.slug}`,
      label: s.label,
      blurb: admin ? IN_ADMIN_BLURB : s.blurb,
      icon: s.icon,
      inAdmin: admin !== null,
    };
  });
  const operator = viewer.role === "admin" && (viewer.installWide ?? true);
  // The notetaker's own Google, Zoom and Teams accounts: a page of its own (/connect), the box's, managers only.
  if (operator) rows.push({ id: "connect", group: "server", href: "/connect", label: "Connect", blurb: "The notetaker's own accounts", icon: Bot, inAdmin: false });
  if (operator && serverUrl) rows.push({ id: "server", group: "server", href: serverUrl, label: "Server setup", blurb: SERVER_SETUP_COPY.title, icon: Server, inAdmin: true });
  return SETTINGS_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    rows: rows.filter((row) => row.group === group.id).map(({ group: _group, ...row }) => row),
  })).filter((group) => group.rows.length > 0);
}

export const DEFAULT_SECTION = "calendar";

export function findSection(slug: string | undefined): SettingsSection | undefined {
  return SETTINGS_SECTIONS.find((s) => s.slug === slug || s.aliases?.includes(slug ?? ""));
}
