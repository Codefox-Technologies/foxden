"use client";

import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Activity, Bot, Braces, Building2, Cable, Coins, Database, Download, Inbox, Kanban, KeyRound, ListChecks, ListOrdered, Mail, MailWarning, Package, Settings2, Share2, SlidersHorizontal, Target, ToggleRight, UserRound, Users, Workflow } from "lucide-react";
import { ACCESS_SETTINGS_IA, SETTINGS_GROUPS, SETTINGS_IN_PRODUCT } from "@codefox/shared/access";
import { Select } from "@brand/react/controls";
import type { FennecSettingsInAdmin } from "@/modules/access/in-admin";
import { LINKEDIN_CAPTURE } from "@/modules/integrations/linkedin-capture";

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
const ACCESS_ICONS = { people: Users, organization: Building2, sharing: Share2 } as const;

const ACCESS_TABS = ACCESS_SETTINGS_IA.map((s) => ({
  href: `/settings/${s.slug}`,
  key: s.slug,
  page: s.slug,
  label: s.label,
  description: s.blurb,
  icon: ACCESS_ICONS[s.slug],
  adminOnly: s.adminOnly,
  group: "people" as const,
}));

/**
 * The shelves the tabs sit on, in the order they are drawn (FNC-239): what is
 * your own, what the workspace is, how it sells, the records it keeps, who is
 * in it, what it is connected to, and what belongs to the server.
 *
 * The first, second and last are the suite's three parts (`SETTINGS_GROUPS`:
 * You, Workspace, Server;), with the suite's words, so the menu
 * starts and ends the same in every product. Fennec has too many workspace
 * pages for one shelf, so the four between are its own finer shelves of the
 * workspace.
 *
 * Twenty-one two-line rows made finding anything a linear scan; each is one
 * line now, its blurb the link's tooltip and the screen's own heading.
 *
 * The four record types (Customize) open the records shelf, each with the
 * sidebar's icon for it, and every member can read them (their editing
 * controls are an admin's).
 */
const GROUPS = ["you", "workspace", "sales", "records", "people", "connections", "server"] as const;
type Group = (typeof GROUPS)[number];

/** The suite's words for the shelves that are the suite's parts; the rest are Fennec's, from the catalogue. */
const SUITE_SHELF = new Map<string, string>(SETTINGS_GROUPS.map((part) => [part.id, part.label]));

type Tab = (typeof TABS)[number];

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
  // A person's own: how they sign in, call and are told, and their keys for the browser extension. Theirs, so every
  // member has the shelf.
  { href: "/settings/account", key: "account", page: "account", icon: UserRound, group: "you" },
  { href: "/settings/mcp", key: "mcp", page: "mcp", icon: KeyRound, group: "you" },
  { href: "/settings", key: "workspace", page: "workspace", icon: Settings2, group: "workspace" },
  { href: "/settings/options", key: "options", page: "options", icon: SlidersHorizontal, adminOnly: true, group: "workspace" },
  { href: "/settings/picklists", key: "picklists", page: "picklists", icon: ListOrdered, adminOnly: true, group: "workspace" },
  { href: "/settings/pages", key: "pages", page: "pages", icon: ToggleRight, adminOnly: true, group: "workspace" },
  { href: "/settings/currencies", key: "currencies", page: "currencies", icon: Coins, adminOnly: true, group: "workspace" },
  { href: "/settings/pipelines", key: "pipelines", page: "pipelines", icon: Workflow, group: "sales" },
  { href: "/settings/targets", key: "targets", page: "targets", icon: Target, adminOnly: true, group: "sales" },
  { href: "/settings/templates", key: "templates", page: "templates", icon: Mail, group: "sales" },
  { href: "/settings/catalogue", key: "catalogue", page: "catalogue", icon: Package, adminOnly: true, module: "catalogue", group: "sales" },
  { href: "/settings/rules", key: "automation", page: "automation", icon: Bot, group: "sales" },
  { href: "/settings/customize", key: "dataModel", page: "dataModel", icon: Database, group: "records" },
  { href: "/settings/customize/leads", key: "customizeLeads", page: "customizeLeads", icon: Inbox, group: "records" },
  { href: "/settings/customize/contacts", key: "customizeContacts", page: "customizeContacts", icon: Users, group: "records" },
  { href: "/settings/customize/companies", key: "customizeCompanies", page: "customizeCompanies", icon: Building2, group: "records" },
  { href: "/settings/customize/deals", key: "customizeDeals", page: "customizeDeals", icon: Kanban, group: "records" },
  { href: "/settings/company-matching", key: "companyMatching", page: "companyMatching", icon: Building2, adminOnly: true, group: "records" },
  ...ACCESS_TABS,
  { href: "/settings/audit", key: "audit", page: "audit", icon: Activity, adminOnly: true, group: "people" },
  { href: "/settings/integrations", key: "integrations", page: "integrations", icon: Cable, group: "connections" },
  { href: "/settings/synced-email", key: "syncedEmail", page: "syncedEmail", icon: MailWarning, adminOnly: true, group: "connections" },
  { href: "/settings/webhooks", key: "webhooks", page: "webhooks", icon: Braces, adminOnly: true, group: "server" },
  { href: "/settings/jobs", key: "jobs", page: "jobs", icon: ListChecks, adminOnly: true, group: "server" },
  { href: "/settings/updates", key: "updates", page: "updates", icon: Download, adminOnly: true, group: "server" },
];

export function SettingsNav({
  isAdmin,
  modules = [],
  inAdmin = { ...SETTINGS_IN_PRODUCT, updates: null },
}: {
  isAdmin: boolean;
  /** What Codefox Admin holds for this Fennec, so the menu leads there, or leaves the row out, instead of to a page of its own. */
  inAdmin?: FennecSettingsInAdmin;
  /** Optional modules that are switched on, prop-drilled for the same reason
   *  the sidebar's are: this is a client component. */
  modules?: readonly string[];
}) {
  const pathname = usePathname();
  const router = useRouter();
  // A setting has one home. Connected to Admin, the company's name and brand are Admin's and its console updates
  // every product, so Company and Updates leave the menu (their addresses lead to Admin). Fennec's own log, webhooks
  // and jobs stay Fennec's.
  const inAdminOnly = (key: string) => (key === "organization" && inAdmin.company !== null) || (key === "updates" && inAdmin.updates !== null);
  const own = TABS.filter(
    (tab) => (!tab.adminOnly || isAdmin) && (!tab.module || modules.includes(tab.module)) && !inAdminOnly(tab.key) && (tab.key !== "mcp" || LINKEDIN_CAPTURE),
  );
  // While Admin manages people, People is Admin's page.
  const tabs: Tab[] = own.map((tab) => (tab.key === "people" && inAdmin.people ? { ...tab, href: inAdmin.people } : tab));
  const t = useTranslations("settings.tabs");
  const tp = useTranslations("settings.pages");
  const tg = useTranslations("settings.navGroups");
  // Options' blurb names what partners see, which is nothing with the partners
  // module off.
  const blurb = (page: string) =>
    tp(page === "options" && !modules.includes("partners") ? "optionsDescriptionNoPartners" : `${page}Description`);
  // The Workspace tab and the Data model overview are their exact address; their record types' tabs sit under the second.
  const isActive = (href: string) => (href === "/settings" || href === "/settings/customize" ? pathname === href : pathname.startsWith(href));
  const activeTab = tabs.find((tab) => isActive(tab.href)) ?? tabs.find((tab) => tab.href === "/settings") ?? tabs[0];
  // A group with no visible tabs — every one of its members admin-only, or its
  // module switched off — must not leave a heading over nothing.
  const shelves = GROUPS.map((group) => ({
    group,
    tabs: tabs.filter((tab) => tab.group === group),
  })).filter((shelf) => shelf.tabs.length > 0);

  return (
    <>
      {/* Below 1280px: the menu is one select over the screen it opens. */}
      <div className="xl:hidden">
        <label htmlFor="settings-section" className="sr-only">
          Settings section
        </label>
        <Select id="settings-section" value={activeTab?.href} onChange={(event) => (/^https?:/.test(event.target.value) ? window.location.assign(event.target.value) : router.push(event.target.value))} className="w-full">
          {shelves.map(({ group, tabs: shelfTabs }) => (
            <optgroup key={group} label={SUITE_SHELF.get(group) ?? tg(group)}>
              {shelfTabs.map((tab) => <option key={tab.href} value={tab.href}>{tab.label ?? t(tab.key)}</option>)}
            </optgroup>
          ))}
        </Select>
      </div>
      <aside className="hidden xl:block">
        {/* The den library's settings nav (kit/layout.css): its group labels,
            its rows and the canon's one marker for "here" (canon 6). Not the
            rail's classes, which den canon v9 paints for the dark rail. The
            links stay Next's, so a section opens without a page load. */}
        <nav aria-label="Settings sections" className="fx-settings-nav sticky top-6 max-h-[calc(100dvh-3rem)] overflow-y-auto overscroll-contain">
          {shelves.map(({ group, tabs: shelfTabs }) => (
            <div key={group} className="fx-settings-nav-group">
              <h2 className="fx-settings-nav-label">{SUITE_SHELF.get(group) ?? tg(group)}</h2>
              {shelfTabs.map((tab) => {
                const Icon = tab.icon;
                return (
                  <Link
                    key={tab.href}
                    href={tab.href}
                    title={tab.description ?? blurb(tab.page)}
                    aria-current={isActive(tab.href) ? "page" : undefined}
                    className="fx-settings-nav-link"
                  >
                    <span className="fx-layout-icon" aria-hidden>
                      <Icon className="size-4" />
                    </span>
                    <span>{tab.label ?? t(tab.key)}</span>
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
      </aside>
    </>
  );
}
