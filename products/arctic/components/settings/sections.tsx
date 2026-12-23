import { BookA, Bot, Building2, CalendarClock, History, RefreshCw, Server, Users } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { settingsMenu as menuOf } from "@brand/react/settings-menu";
import {
  ACCESS_SETTINGS_IA,
  SETTINGS_IN_PRODUCT,
  SETTINGS_PAGE_NAMES,
  type SettingsGroupId,
  type SettingsInAdmin,
} from "@codefox/shared/access";
import { CalendarPanel } from "./CalendarPanel";
import { PeoplePanel } from "./PeoplePanel";
import { CompanyPanel } from "./CompanyPanel";
import { GlossaryPanel } from "./GlossaryPanel";
import { NotetakerPanel } from "./NotetakerPanel";
import { UpdatesPanel } from "./UpdatesPanel";
import { ActivityLogPanel } from "./ActivityLogPanel";

/**
 * The rail's menu, the router and each page's heading all read this list, so they cannot disagree. Parts,
 * order and shared page names are the suite's (`SETTINGS_GROUPS`, `SETTINGS_PAGE_NAMES`).
 * A setting has one home: what Codefox Admin manages is a row that leads to Admin. Arctic keeps Company, for
 * its own default sharing, and Updates, whose automatic switch has no home in Admin (lib/in-admin.ts). An
 * address that moved redirects from `next.config.mjs`.
 */
export interface SettingsSection {
  slug: string;
  label: string;
  blurb: string;
  icon: LucideIcon;
  group: SettingsGroupId;
  Panel: () => React.ReactNode;
  /** Never drawn for anyone else, rather than drawn and refused. */
  adminOnly?: boolean;
  /**
   * Reaches the box itself, so it is hidden from a playground workspace admin who is not an operator; the API
   * refuses them too.
   */
  installWide?: boolean;
  /** Cannot work on the playground, so it is hidden there and the page 404s. */
  offInPlayground?: boolean;
}

const ACCESS_SECTIONS: SettingsSection[] = (
  [
    { slug: "people", icon: Users, Panel: PeoplePanel },
    { slug: "organization", icon: Building2, Panel: CompanyPanel },
  ] as const
).map((page) => {
  const { label, blurb, adminOnly } = ACCESS_SETTINGS_IA.find((s) => s.slug === page.slug)!;
  // A playground workspace is one person's own: nobody to invite.
  return { ...page, label, blurb, adminOnly, group: "workspace", offInPlayground: true };
});

const SETTINGS_SECTIONS: SettingsSection[] = [
  {
    slug: "calendar",
    label: "Calendar",
    blurb: "Your calendar, and who its meetings are for",
    icon: CalendarClock,
    group: "you",
    Panel: CalendarPanel,
  },
  ...ACCESS_SECTIONS,
  {
    // Members see it read-only, because it explains a corrected word in their transcript.
    slug: "glossary",
    label: "Glossary",
    blurb: "Names and terms, spelled right in notes and transcripts",
    icon: BookA,
    group: "workspace",
    Panel: GlossaryPanel,
  },
  {
    slug: "notetaker",
    label: "Notetaker",
    blurb: "Its name, its accounts and its room for calls",
    icon: Bot,
    group: "server",
    Panel: NotetakerPanel,
    adminOnly: true,
    installWide: true,
  },
  {
    slug: "updates",
    label: SETTINGS_PAGE_NAMES.updates,
    blurb: "The version this server runs",
    icon: RefreshCw,
    group: "server",
    Panel: UpdatesPanel,
    adminOnly: true,
    installWide: true,
  },
  {
    // The workspace's log, not the box's, so a playground workspace's manager sees their own.
    slug: "activity",
    label: SETTINGS_PAGE_NAMES.activity,
    blurb: "Who changed what in this workspace",
    icon: History,
    group: "server",
    Panel: ActivityLogPanel,
    adminOnly: true,
  },
];

export interface SettingsViewer {
  role: "admin" | "member";
  installWide?: boolean;
  playground?: boolean;
}

function sectionsFor({ role, installWide = true, playground = false }: SettingsViewer): SettingsSection[] {
  return SETTINGS_SECTIONS.filter(
    (s) => (!s.adminOnly || role === "admin") && (!s.installWide || installWide) && !(playground && s.offInPlayground),
  );
}

interface SettingsMenuRow {
  id: string;
  href: string;
  label: string;
  blurb: string;
  icon: LucideIcon;
  inAdmin: boolean;
}

export interface SettingsMenuGroup {
  id: SettingsGroupId;
  label: string;
  rows: SettingsMenuRow[];
}

/**
 * `inAdmin` says which pages Admin holds; `serverUrl` is null while Admin is not connected. People and the
 * Server row into Admin are the suite Owner's (`opensAdmin`), offered to nobody by default.
 */
export function settingsMenu(
  viewer: SettingsViewer,
  { inAdmin = SETTINGS_IN_PRODUCT, serverUrl = null, opensAdmin = false }: { inAdmin?: SettingsInAdmin; serverUrl?: string | null; opensAdmin?: boolean } = {},
): SettingsMenuGroup[] {
  const operator = viewer.role === "admin" && (viewer.installWide ?? true);
  const pages = sectionsFor(viewer).map((s) => ({
    id: s.slug,
    group: s.group,
    href: `/settings/${s.slug}`,
    label: s.label,
    blurb: s.blurb,
    adminHolds: s.slug === "people" ? ("people" as const) : s.slug === "organization" ? ("company" as const) : undefined,
  }));
  // The Server row is for the people who run the box.
  const menu = menuOf({ pages, manage: viewer.role === "admin", inAdmin, serverUrl: operator ? serverUrl : null, opensAdmin });
  return menu.map((group) => ({
    id: group.id as SettingsGroupId,
    label: group.group,
    rows: group.items.map((item) => {
      const id = item["data-page"];
      return { id, href: item.href, label: item.label, blurb: item.title ?? "", icon: findSection(id)?.icon ?? Server, inAdmin: item.inAdmin === true };
    }),
  }));
}

/**
 * Null while the section is Arctic's. The section's own address leads there too, so a bookmark never lands on
 * a second copy.
 */
export function sectionInAdmin(slug: string | undefined, inAdmin: SettingsInAdmin): string | null {
  const section = findSection(slug);
  if (section?.slug === "people") return inAdmin.people;
  if (section?.slug === "organization") return inAdmin.company;
  return null;
}

export const DEFAULT_SECTION = "calendar";

export function findSection(slug: string | undefined): SettingsSection | undefined {
  return SETTINGS_SECTIONS.find((s) => s.slug === slug);
}
