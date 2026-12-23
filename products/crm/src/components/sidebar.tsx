"use client";

import { Suspense, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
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
import { SuiteBell, type SuiteBellSource } from "@brand/react/SuiteBell";
import { accountChip } from "@codefox/shared/access";
import { ThemeMenu } from "@brand/react/ThemeMenu";
import { useTheme } from "@brand/react/use-theme";
import { AssistantTrigger } from "@brand/react/CommandPalette";
import { CrmKeys } from "@/components/crm-keys";
import { useNavAs } from "@/components/nav-as";
import { themeConfig } from "@/lib/theme";
import { PAGES, hiddenPages, inPersonalOrder, pageOfPath, type PageKey, type SidebarLayout } from "@/modules/settings/pages";
import { SidebarCustomise, SidebarItemMenu } from "@/components/sidebar-customise";
import { AlertsButton, type AlertsSetup } from "@/components/alerts-button";
import { FavouritesSection } from "@/components/favourites";
import type { Favourite } from "@/modules/favourites/kinds";

const PAGE_ICONS: Record<PageKey, IconName> = {
  myWeek: "layout-dashboard",
  leads: "inbox",
  deals: "kanban",
  contacts: "users",
  companies: "building-2",
  partners: "heart-handshake",
  tasks: "square-check",
  reports: "chart-column",
};

/**
 * `PAGES` keeps its own order: the landing order when Overview is switched off. Every page must be in exactly one
 * group here, or it drops out of the rail.
 */
const NAV_GROUPS = [
  { id: "day", pages: ["myWeek", "tasks"] },
  { id: "pipeline", pages: ["leads", "deals"] },
  { id: "accounts", pages: ["companies", "contacts", "partners"] },
  { id: "insights", pages: ["reports"] },
] as const satisfies ReadonlyArray<{ id: string; pages: readonly PageKey[] }>;

export function Sidebar({
  user,
  bugReports = false,
  modules = [],
  pagesOff = [],
  assistant = false,
  overdueTasks = 0,
  views = [],
  layout = { order: [], off: [] },
  favourites = [],
  alerts,
  face,
  inbox,
}: {
  user: SessionUser;
  bugReports?: boolean;
  /** Passed down because a client component cannot read server env. */
  modules?: readonly string[];
  pagesOff?: readonly string[];
  assistant?: boolean;
  overdueTasks?: number;
  views?: readonly { list: string; name: string; href: string }[];
  layout?: SidebarLayout;
  favourites?: readonly Favourite[];
  alerts?: AlertsSetup;
  /** As Codefox Admin holds them (`accountFace`); Fennec's own name when absent. */
  face?: AccountFace;
  /** The suite's inbox in Admin while connected, else Fennec's own. */
  inbox: SuiteBellSource;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const t = useTranslations("nav");
  // A Team lead is stored as a member who sees the team; the rail says their level.
  const tTeam = useTranslations("settings.team");

  // `hiddenPages` decides both a module that is off and a page an admin switched off, for the palette too.
  const hidden = hiddenPages(pagesOff, modules);
  const shown = (key: PageKey) => !hidden.has(key);
  // A favourite goes with its page (a partner, while Partners is switched off).
  const starred = favourites.filter((f) => { const page = pageOfPath(f.href); return !page || !hidden.has(page); });
  const mine = (key: PageKey) => !layout.off.includes(key);
  // A page can name its item when its address does not (`NavAs`).
  const navAs = useNavAs();
  const navPath = navAs ?? PAGES.find((page) => page.key === pageOfPath(pathname))?.href ?? pathname;
  const activeHref = pickActive(navPath, PAGES.filter((page) => shown(page.key) && mine(page.key)).map((page) => page.href));
  const screen = PAGES.find((page) => page.href === activeHref);

  const row = (key: PageKey): RailItem => {
    const { href } = PAGES.find((page) => page.key === key)!;
    return {
      href,
      label: t(key),
      icon: <Icon name={PAGE_ICONS[key]} size={RAIL_ICON} />,
      active: href === activeHref,
      badge:
        key === "tasks" && overdueTasks > 0 ? (
          <span className="rail-overdue" title={t("overdueBadge", { count: overdueTasks })}>
            <span aria-hidden>{overdueTasks > 99 ? "99+" : overdueTasks}</span>
            <span className="sr-only">, {t("overdueBadge", { count: overdueTasks })}</span>
          </span>
        ) : undefined,
    };
  };

  // A pinned view rides under its list's page, so it goes when the page is switched off. One whose address
  // is the page's own, or another view's, is that row already.
  const viewHrefs = new Set<string>();
  const viewRows = (key: PageKey): RailItem[] => {
    const page = PAGES.find((p) => p.key === key)!.href;
    return views
      .filter((view) => view.list === key && view.href !== page && !viewHrefs.has(view.href) && viewHrefs.add(view.href))
      .map((view) => ({ href: view.href, label: view.name, icon: <Icon name="star" size={14} className="rail-view" />, active: false }));
  };

  const pageGroups = NAV_GROUPS.map(({ id, pages }) => ({ id, pages: inPersonalOrder(pages, layout.order).filter(shown) }));
  const settings: RailItem = {
    href: "/settings",
    label: t("settings"),
    icon: <Icon name="settings" size={RAIL_ICON} />,
    active: isPathActive(pathname, "/settings"),
  };
  // The letters are worked out once, here, and pinned to each rail row and each destination alike, so the
  // letter the rail draws is the one SuiteKeys listens for. A pinned view takes none.
  const destinationRows = [...pageGroups.flatMap(({ id, pages }) => pages.map((key) => row(key))), settings];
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
      items: pages.filter(mine).flatMap((key) => [
        { ...keyed(row(key)), menu: <SidebarItemMenu page={key} label={t(key)} admin={user.role === "admin"} off={layout.off} /> },
        ...viewRows(key).map((view) => ({ ...view, key: false as const })),
      ]),
    })).filter((group) => group.items.length > 0),
    { id: "setup", items: [keyed(settings)] },
  ];

  return (
    <>
    <ProductRail
      app="fennec"
      home="/"
      // The rail's saved width, collapse and pins: keep the key.
      storageKey="fennec:sidebar"
      pinnable
      groups={[{ id: "favourites", section: ({ collapsed }) => <FavouritesSection items={starred} collapsed={collapsed} /> }, ...groups]}
      account={{ email: user.email, name: face?.name || user.name || null, image: face?.image ?? null, profileHref: face?.profileHref ?? null, role: accountChip(user.role === "member" && user.seesTeam ? tTeam("seesTeam") : user.role, face?.owner === true), signOutAction: logoutAction, signOutLabel: t("signOut") }}
      bell={(placement) => (
        <SuiteBell
          source={inbox}
          app="fennec"
          product="Fennec"
          onNavigate={(href) => router.push(href)}
          side={placement === "rail" ? "right" : "bottom"}
          align={placement === "rail" ? "start" : "end"}
          triggerClassName={`relative ${placement === "rail" ? "fx-rail-icon-btn" : "fx-menu-btn"}`}
          emptyHint={t("bell.empty")}
        />
      )}
      search={t("search")}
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
          {assistant ? <div onClickCapture={closeDrawer}><AssistantTrigger compact={collapsed} /></div> : null}
            {alerts ? (
              <Suspense fallback={null}>
                <AlertsButton alerts={alerts} />
              </Suspense>
            ) : null}
            <SidebarCustomise
              layout={layout}
              teamHidden={user.role === "admin" ? PAGES.filter((p) => pagesOff.includes(p.key) && (!("module" in p) || modules.includes(p.module))).map((p) => ({ key: p.key, label: t(p.key) })) : []}
              groups={pageGroups.filter((group) => group.pages.length > 0).map(({ id, pages }) => ({
                id,
                label: id === "day" ? undefined : t(`groups.${id}`),
                pages: pages.map((key) => ({ key, label: t(key), icon: row(key).icon })),
              }))}
            />
            <ThemeMenu value={themePref} onValueChange={setThemePref} />
        </div>
      )}
    />
    <CrmKeys destinations={destinationRows.map(keyed)} hidden={[...hidden]} favourites={starred} admin={user.role === "admin"} onHelp={() => setHelpOpen(true)} />
    </>
  );
}
