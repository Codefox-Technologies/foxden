"use client";

import { usePathname } from "next/navigation";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Activity, Bot, Building2, Cable, Database, Download, ListChecks, Mail, Package, Server, Settings2, Target, UserRound, Users, Workflow } from "lucide-react";
import { ACCESS_SETTINGS_IA, SETTINGS_IN_PRODUCT } from "@codefox/shared/access";
import { SettingsMenu } from "@brand/react/Layouts";
import { settingsMenu } from "@brand/react/settings-menu";
import type { FennecSettingsInAdmin } from "@/modules/access/in-admin";

/**
 * People / Organization / Sharing come from `ACCESS_SETTINGS_IA` — the suite's
 * list, in the suite's order, with the suite's labels.
 *
 * Fennec's team tab used to sit eighth of eleven under the key "team"; Corsac
 * put its equivalent second of five and called it "Users"; Arctic had none. An
 * admin who looks after all three had to relearn where "the place you add a
 * colleague" lives every time they switched products. The list is shared now;
 * the rendering below is still entirely Fennec's, and the labels bypass
 * next-intl deliberately — these are suite vocabulary, not this app's chrome
 * (see the note in `copy.ts`).
 */
const ACCESS_ICONS = { people: Users, organization: Building2 } as const;

// Fennec has nothing private to share, so the suite's Sharing page has nothing to say here.
const ACCESS_TABS = ACCESS_SETTINGS_IA.flatMap((s) => (s.slug === "sharing" ? [] : [{
  href: `/settings/${s.slug}`,
  key: s.slug,
  page: s.slug,
  label: s.label,
  description: s.blurb,
  icon: ACCESS_ICONS[s.slug],
  adminOnly: s.adminOnly,
  group: "people" as const,
}]));

/**
 * The shelves the tabs sit on, in the order they are drawn. The first, second
 * and last are the suite's three parts (`SETTINGS_GROUPS`: You, Workspace,
 * Server); how the team sells and who is in it are Fennec's own two finer
 * shelves of the workspace. Each tab is one line, its blurb the link's tooltip
 * and the screen's own heading.
 */
const SHELVES = ["sales", "people"] as const;
type Group = "you" | "workspace" | (typeof SHELVES)[number] | "server";

const TABS: Array<{
  href: string;
  key: string;
  page: string;
  icon: typeof Settings2;
  group: Group;
  adminOnly?: boolean;
  /** Belongs to an optional module; absent means core and always shown. */
  module?: string;
  /** Set only by the shared access tabs, which bring their own words. */
  label?: string;
  description?: string;
}> = [
  // A person's own: how they sign in, call and are told. Theirs, so every member has the shelf. Their keys for the
  // browser extension are on Integrations, beside the LinkedIn capture they serve.
  { href: "/settings/account", key: "account", page: "account", icon: UserRound, group: "you" },
  { href: "/settings", key: "workspace", page: "workspace", icon: Settings2, group: "workspace" },
  { href: "/settings/pipelines", key: "pipelines", page: "pipelines", icon: Workflow, group: "sales" },
  { href: "/settings/targets", key: "targets", page: "targets", icon: Target, adminOnly: true, group: "sales" },
  { href: "/settings/templates", key: "templates", page: "templates", icon: Mail, group: "sales" },
  { href: "/settings/catalogue", key: "catalogue", page: "catalogue", icon: Package, adminOnly: true, module: "catalogue", group: "sales" },
  { href: "/settings/rules", key: "automation", page: "automation", icon: Bot, group: "sales" },
  { href: "/settings/customize", key: "dataModel", page: "dataModel", icon: Database, group: "workspace" },
  ...ACCESS_TABS,
  { href: "/settings/audit", key: "audit", page: "audit", icon: Activity, adminOnly: true, group: "people" },
  { href: "/settings/integrations", key: "integrations", page: "integrations", icon: Cable, group: "workspace" },
  { href: "/settings/jobs", key: "jobs", page: "jobs", icon: ListChecks, adminOnly: true, group: "server" },
  { href: "/settings/updates", key: "updates", page: "updates", icon: Download, adminOnly: true, group: "server" },
];

/** The words the menu needs, from Fennec's catalogue. */
export interface SettingsMenuWords {
  /** A tab's name, by key. */
  tab: (key: string) => string;
  /** A page's one line, by page. */
  blurb: (page: string) => string;
  /** One of Fennec's own shelves, by id. */
  shelf: (id: string) => string;
}

/**
 * Fennec's pages for the library's menu (`settingsMenu`), which applies the suite's rules: who manages what, a part
 * with nothing in it not drawn, and a setting with one home. Connected to Admin, People and Company lead to Admin's
 * pages and Updates gives way to the Server row into Admin, which updates and restarts every product, for the suite's
 * Owner only (`opensAdmin`); for any other manager they leave the menu. Fennec's own log, webhooks and jobs stay
 * Fennec's.
 */
export function fennecSettingsMenu({ isAdmin, opensAdmin, inAdmin, modules, pathname, words }: {
  isAdmin: boolean;
  opensAdmin: boolean;
  inAdmin: FennecSettingsInAdmin;
  modules: readonly string[];
  pathname: string;
  words: SettingsMenuWords;
}) {
  // The Workspace tab is its exact address, which every other tab's sits under.
  const isActive = (href: string) => (href === "/settings" ? pathname === href : pathname.startsWith(href));
  const own = TABS.filter((tab) => !tab.module || modules.includes(tab.module));
  return settingsMenu({
    // Company is Admin's page: a Fennec running alone keeps the name on Workspace, so it has no row.
    pages: own.filter((tab) => tab.key !== "organization" || inAdmin.company).map((tab) => {
      const Icon = tab.icon;
      return {
        id: tab.key,
        group: tab.group,
        href: tab.href,
        label: tab.label ?? words.tab(tab.key),
        blurb: tab.description ?? words.blurb(tab.page),
        icon: <Icon className="size-4" />,
        manage: tab.adminOnly === true,
        alone: tab.key === "updates",
        adminHolds: tab.key === "people" ? ("people" as const) : tab.key === "organization" ? ("company" as const) : undefined,
      };
    }),
    manage: isAdmin,
    opensAdmin,
    inAdmin,
    serverUrl: inAdmin.updates,
    shelves: SHELVES.map((id) => ({ id, label: words.shelf(id) })),
    current: own.find((tab) => isActive(tab.href))?.key ?? null,
    serverIcon: <Server className="size-4" />,
  });
}

export function SettingsNav({
  isAdmin,
  opensAdmin,
  modules = [],
  inAdmin = { ...SETTINGS_IN_PRODUCT, updates: null },
}: {
  isAdmin: boolean;
  /** Whether this person is the suite's Owner: only then are Company and the Server row into Admin offered. */
  opensAdmin: boolean;
  /** What Codefox Admin holds for this Fennec, so the menu leads there instead of to a page of its own. */
  inAdmin?: FennecSettingsInAdmin;
  /** Optional modules that are switched on, prop-drilled for the same reason
   *  the sidebar's are: this is a client component. */
  modules?: readonly string[];
}) {
  const pathname = usePathname();
  const t = useTranslations("settings.tabs");
  const tp = useTranslations("settings.pages");
  const tg = useTranslations("settings.navGroups");
  const nav = fennecSettingsMenu({
    isAdmin,
    opensAdmin,
    inAdmin,
    modules,
    pathname,
    words: {
      tab: (key) => t(key),
      blurb: (page) => tp(`${page}Description`),
      shelf: (id) => tg(id),
    },
  });

  return (
    <div className="min-w-0">
      {/* The library's settings menu (kit/layout.css): the side list from 1280px, held in view, and below it one row
          naming the screen you are on that opens the same list and closes once a section is chosen. The links stay
          Next's, so a section opens without a page load. */}
      <SettingsMenu nav={nav} label="Settings sections" linkAs={Link} headingLevel={2} className="sticky top-6 max-h-[calc(100dvh-3rem)] overflow-y-auto overscroll-contain" />
    </div>
  );
}
