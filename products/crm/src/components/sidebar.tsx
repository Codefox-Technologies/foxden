"use client";

import { Suspense, useState } from "react";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import type { SessionUser } from "@/modules/auth/service";
import type { AccountFace } from "@codefox/shared/contracts/people-profile.ts";
import { logoutAction } from "@/app/(auth)/actions";
import { Icon, type IconName } from "@brand/react/icons";
import { goToLetters } from "@brand/react/keys";
import { everywhere } from "@brand/react/shortcuts";
import { useRecordWords } from "@/components/record-words";
import { isPathActive, pickActive, type RailGroup, type RailItem } from "@brand/react/Rail";
import { ProductRail, RAIL_ICON } from "@brand/react/ProductRail";
import { accountChip } from "@codefox/shared/access";
import { ThemeMenu } from "@brand/react/ThemeMenu";
import { useTheme } from "@brand/react/use-theme";
import { CrmKeys } from "@/components/crm-keys";
import { CopilotLauncher } from "@/components/copilot/copilot";
import { useNavAs } from "@/components/nav-as";
import { themeConfig } from "@/lib/theme";
import { PAGES, hiddenPages, inPersonalOrder, pageOfPath, type PageKey, type SidebarLayout } from "@/modules/settings/pages";
import { SidebarCustomise, SidebarItemMenu } from "@/components/sidebar-customise";
import { AlertsButton, type AlertsSetup } from "@/components/alerts-button";
import { FennecBell } from "@/components/fennec-bell";
import { FavouritesSection } from "@/components/favourites";
import type { Favourite } from "@/modules/favourites/kinds";

/**
 * Fennec's navigation. The chrome (rail, collapse, resize, pins, drawer, the
 * `[` key) is the suite's `Rail` (packages/brand/react, wearing
 * css/shell.css); what is Fennec's here is the destinations, the groups they
 * sit in, their translated labels, the modules that switch some of them on,
 * and the account row at the foot. Its look is the rail block in globals.css.
 */

/** Each page's icon, from the library's one set (packages/brand/react/icons.tsx), so a
 *  page's mark here is the mark every den rail, the palette and Help draw. The pages
 *  themselves, and which module each belongs to, are `PAGES`. */
export const PAGE_ICONS: Record<PageKey, IconName> = {
  myWeek: "layout-dashboard",
  dashboard: "gauge",
  leads: "inbox",
  deals: "kanban",
  winback: "rotate-ccw",
  contacts: "users",
  companies: "building-2",
  acquisition: "radar",
  partnerLeads: "handshake",
  partners: "heart-handshake",
  tasks: "square-check",
  sequences: "list-ordered",
  reports: "chart-column",
};

/**
 * The rail in the order of a rep's day (Anselm and Dorian: "a better
 * navbar structure", links "categorized"): the day's own work, the pipeline
 * from lead to won back, the accounts, the partners, the numbers. "More" is
 * folded, because nobody uses what is in it (Bastian: Sequences "just
 * noise, not being used", "Acquisition: not being used"). Settings closes the
 * rail on its own, under the groups. `PAGES` keeps its own order: it is the
 * landing order when Overview is switched off, and Settings, Pages lists it.
 *
 * Every page is in exactly one group (page-switch.test.ts), so a page added to
 * `PAGES` cannot drop out of the rail.
 */
export const NAV_GROUPS = [
  { id: "day", pages: ["myWeek", "tasks"] },
  { id: "pipeline", pages: ["leads", "deals", "winback"] },
  { id: "accounts", pages: ["companies", "contacts"] },
  { id: "partners", pages: ["partnerLeads", "partners"] },
  // Sales performance is Reports' second tab, so it takes a row only while
  // Reports is off. Targets come here once the business-logic phase defines
  // them, shown only where a team has set some (Anselm).
  { id: "insights", pages: ["reports", "dashboard"] },
  { id: "more", pages: ["acquisition", "sequences"] },
] as const satisfies ReadonlyArray<{ id: string; pages: readonly PageKey[] }>;

export function Sidebar({
  user,
  bugReports = false,
  modules = [],
  pagesOff = [],
  copilot = false,
  overdueTasks = 0,
  views = [],
  layout = { order: [], off: [] },
  favourites = [],
  alerts,
  face,
}: {
  user: SessionUser;
  /** True when this deployment is wired to Pulse; see `bugReportDestination`. */
  bugReports?: boolean;
  /** The optional modules this instance has switched on (`features.enabledModules()`),
   *  passed down because a client component cannot read server env. */
  modules?: readonly string[];
  /** The pages an admin hid for the team (`pages_off`, from an item's ⋯). */
  pagesOff?: readonly string[];
  /** The CRM Copilot is on (`copilotOn`): its button sits at the rail's foot. */
  copilot?: boolean;
  /** The signed-in person's overdue tasks: Overview's "Overdue" when it shows their work. */
  overdueTasks?: number;
  /** The saved views they pinned (Corwin), each listed under its list's page. */
  views?: readonly { list: string; name: string; href: string }[];
  /** Their own order and hidden pages (Corwin), from `users.sidebar_layout`. */
  layout?: SidebarLayout;
  /** The records they starred (Corwin), in their order (`listFavourites`). */
  favourites?: readonly Favourite[];
  /** Their new-lead alerts, where push is set up on the box (Corwin: moved here from Settings). */
  alerts?: AlertsSetup;
  /** Their name, photo and profile link as Codefox Admin holds them (`accountFace`); Fennec's own name when absent. */
  face?: AccountFace;
}) {
  const pathname = usePathname();
  const t = useTranslations("nav");
  // A Team lead is stored as a member who sees the team; the rail says their level, as Settings, People does.
  const tTeam = useTranslations("settings.team");

  // A page whose module is off on the box, or that an admin switched off, is
  // not here: `hiddenPages` decides both, for the palette too. Only the most
  // specific match is active, so a child route (/deals/win-back) lights its
  // own item without also lighting /deals.
  const hidden = hiddenPages(pagesOff, modules);
  const shown = (key: PageKey) => !hidden.has(key) && (key !== "dashboard" || hidden.has("reports"));
  // A favourite goes with its page (a partner, while Partners is switched off).
  const starred = favourites.filter((f) => { const page = pageOfPath(f.href); return !page || !hidden.has(page); });
  // What the person hid leaves only their rail (Corwin): the palette
  // and the address still open it.
  const mine = (key: PageKey) => !layout.off.includes(key);
  // A page can name its item when its address does not (`NavAs`: a lead in discovery lights Opportunities).
  const navAs = useNavAs();
  const navPath = navAs ?? (!hidden.has("reports") && isPathActive(pathname, "/dashboard") ? "/reports" : pathname);
  const activeHref = pickActive(navPath, PAGES.filter((page) => shown(page.key) && mine(page.key)).map((page) => page.href));
  const screen = PAGES.find((page) => page.href === activeHref);

  const row = (key: PageKey, quiet: boolean): RailItem => {
    const { href } = PAGES.find((page) => page.key === key)!;
    return {
      href,
      label: t(key),
      icon: <Icon name={PAGE_ICONS[key]} size={RAIL_ICON} className={quiet ? "rail-quiet" : undefined} />,
      active: href === activeHref,
      // A quiet number, and none at zero: the rail is not an alarm panel.
      badge:
        key === "tasks" && overdueTasks > 0 ? (
          <span className="rail-overdue" title={t("overdueBadge", { count: overdueTasks })}>
            <span aria-hidden>{overdueTasks > 99 ? "99+" : overdueTasks}</span>
            <span className="sr-only">, {t("overdueBadge", { count: overdueTasks })}</span>
          </span>
        ) : undefined,
    };
  };

  // A pinned view rides under its list's page, so it goes when the page is
  // switched off. One whose address is the page's own, or another view's, is
  // that row already.
  const viewHrefs = new Set<string>();
  const viewRows = (key: PageKey): RailItem[] => {
    const page = PAGES.find((p) => p.key === key)!.href;
    return views
      .filter((view) => view.list === key && view.href !== page && !viewHrefs.has(view.href) && viewHrefs.add(view.href))
      .map((view) => ({ href: view.href, label: view.name, icon: <Icon name="star" size={14} className="rail-view" />, active: false }));
  };

  // Each group's pages in the person's own order; the groups stay where they are.
  const pageGroups = NAV_GROUPS.map(({ id, pages }) => ({ id, pages: inPersonalOrder(pages, layout.order).filter(shown) }));
  const settings: RailItem = {
    href: "/settings",
    label: t("settings"),
    icon: <Icon name="settings" size={RAIL_ICON} />,
    active: isPathActive(pathname, "/settings"),
  };
  // Every page the palette and G reach, the settings last. Their letters are worked out once, here,
  // and pinned to each rail row and each destination alike, so the letter the rail draws is the one
  // SuiteKeys listens for (canon 4.2: "a drawn letter always does what it says"), whatever the
  // person hid from their own rail. A pinned view is a thing, not a destination, and takes none.
  const destinationRows = [...pageGroups.flatMap(({ id, pages }) => pages.map((key) => row(key, id === "more"))), settings];
  const letterOf = new Map([...goToLetters(destinationRows)].map(([letter, item]) => [item.href, letter]));
  const keyed = <T extends RailItem>(item: T): T => ({ ...item, key: letterOf.get(item.href) ?? false });
  const [helpOpen, setHelpOpen] = useState(false);
  const { pref: themePref, setPref: setThemePref } = useTheme(themeConfig);
  const w = useRecordWords();
  const about = screen ? t(`about.${screen.key}` as never) : isPathActive(pathname, "/settings") ? t("about.settings") : t("about.other");
  const groups: RailGroup[] = [
    ...pageGroups.map(({ id, pages }): RailGroup => ({
      id,
      label: id === "day" ? undefined : t(`groups.${id}`),
      // Folded until somebody opens it; the rail remembers who did.
      ...(id === "more" ? { collapsible: true, defaultClosed: true } : {}),
      // Each page's ⋯ (Corwin): off your own sidebar, and for an admin off the team's.
      items: pages.filter(mine).flatMap((key) => [
        { ...keyed(row(key, id === "more")), menu: <SidebarItemMenu page={key} label={t(key)} admin={user.role === "admin"} off={layout.off} /> },
        ...viewRows(key).map((view) => ({ ...view, key: false as const })),
      ]),
    })).filter((group) => group.items.length > 0),
    { id: "setup", items: [keyed(settings)] },
  ];

  return (
    <>
    {/* The suite's one rail (ProductRail, as Corsac, Pampas, Culpeo and Cape wear it): the lockup and switcher, the
        bell in the head and the phone bar, the search over the rows, and the foot as Report a bug, Help, Fennec's own
        tools, then the account. What is Fennec's is its pages, its bell, its Help and those tools. */}
    <ProductRail
      app="fennec"
      home="/"
      // The rail's saved width, collapse and pins, kept under the key it always had.
      storageKey="fennec:sidebar"
      // Thirteen destinations with every module on: the one rail in the suite
      // long enough that pinning the three you live in earns its place.
      pinnable
      groups={[{ id: "favourites", section: ({ collapsed }) => <FavouritesSection items={starred} collapsed={collapsed} /> }, ...groups]}
      account={{ email: user.email, name: face?.name || user.name || null, image: face?.image ?? null, profileHref: face?.profileHref ?? null, role: accountChip(user.role === "member" && user.seesTeam ? tTeam("seesTeam") : user.role, face?.owner === true), signOutAction: logoutAction, signOutLabel: t("signOut") }}
      bell={(placement) => <FennecBell placement={placement} />}
      search={t("search")}
      // Help, and the "?" key (canon 7.8): what this page shows, the shortcuts with the G letters, and the docs.
      help={{
        title: t("help"),
        about: <p>{w(about)}</p>,
        open: helpOpen,
        onOpenChange: setHelpOpen,
        docs: null,
        shortcuts: [everywhere(new Map([...letterOf].map(([href, letter]) => [letter, { label: destinationRows.find((row) => row.href === href)!.label }])), { mac: false })],
      }}
      bugReport={bugReports ? { route: screen ? t(screen.key) : null } : undefined}
      footerExtra={({ collapsed, closeDrawer }) => (
        <div className="rail-tools">
          {copilot ? <div onClickCapture={closeDrawer}><CopilotLauncher compact={collapsed} label={t("copilot")} /></div> : null}
          {/* The new-lead alerts (Corwin: moved here from Settings). */}
            {alerts ? (
              <Suspense fallback={null}>
                <AlertsButton alerts={alerts} />
              </Suspense>
            ) : null}
            <SidebarCustomise
              layout={layout}
              // The pages an admin hid for the team, to show again (a module off on the box is the box's).
              teamHidden={user.role === "admin" ? PAGES.filter((p) => pagesOff.includes(p.key) && (!("module" in p) || modules.includes(p.module))).map((p) => ({ key: p.key, label: t(p.key) })) : []}
              groups={pageGroups.filter((group) => group.pages.length > 0).map(({ id, pages }) => ({
                id,
                label: id === "day" ? undefined : t(`groups.${id}`),
                pages: pages.map((key) => ({ key, label: t(key), icon: row(key, false).icon })),
              }))}
            />
            {/* The suite's appearance control on Fennec's stored preference (the shared hook's state). */}
            <ThemeMenu value={themePref} onValueChange={setThemePref} />
        </div>
      )}
    />
      {/* Once, beside the rail: the palette's `g` letters and Pages group are
          the rail's own rows, with the ones the person hid from it. */}
    <CrmKeys destinations={destinationRows.map(keyed)} hidden={[...hidden]} copilot={copilot} favourites={starred} admin={user.role === "admin"} onHelp={() => setHelpOpen(true)} />
    </>
  );
}
