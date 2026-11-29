"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { ProductRail, type ProductRailGroup } from "@brand/react/ProductRail";
import { Icon } from "@brand/react/icons";
import { Banner } from "@brand/react/Notice";
import { buttonClass } from "@brand/react/controls";
import { Help } from "@brand/react/Help";
import { ThemeMenu } from "@brand/react/ThemeMenu";
import { useTheme } from "@brand/react/use-theme";
import { themeConfig } from "@/lib/theme";
import { goToLetters } from "@brand/react/keys";
import { everywhere } from "@brand/react/shortcuts";
import { ConsoleKeys, pageAbout, type SearchEntry } from "@/components/console-keys";
import { ConsoleBell } from "@/components/console-bell";
import { AREAS, AREA_GROUPS, pageOf } from "@/lib/console-navigation";

/** One first-run step, as the shell needs it: where it is done and whether it is. */
export interface GuideStep { id: string; label: string; href: string; done: boolean }

/**
 * The first-run guide, carried onto the page a step opens: which step this is, the way back to the list and the
 * way on to the next one. It draws only on a step's own page and only while the workspace is still starting, so an
 * owner is never left on a settings page wondering what came next.
 */
function StartGuide({ steps, pathname }: { steps: readonly GuideStep[]; pathname: string }) {
  const here = steps.filter(step => step.href.split("#")[0] === pathname);
  if (pathname === "/" || here.length === 0) return null;
  const current = here.find(step => !step.done) ?? here[0]!;
  // The step after this one first, then any left behind: "next" reads forward, and wraps only when nothing is ahead.
  const at = steps.indexOf(current);
  const next = [...steps.slice(at + 1), ...steps.slice(0, at)].find(step => !step.done);
  return <Banner tone={current.done ? "success" : "info"} live="off"
    title={`Getting started, step ${at + 1} of ${steps.length}:`}
    action={<>
      <Link href="/#start" className={buttonClass({ variant: "ghost", size: "sm" })}>All steps</Link>
      {next && <Link href={next.href} className={buttonClass({ variant: current.done ? "primary" : "secondary", size: "sm" })}>Next: {next.label}<Icon name="arrow-right" /></Link>}
    </>}>{current.label}{current.done ? ". Done." : "."}</Banner>;
}

export function ConsoleNav({ admin, counts, searchEntries, bugReports, release, start, installCodes, children }: {
  /** Whether this server gives out install codes (`servesCliReleases`); without it the page is not in the search. */
  installCodes: boolean;
  /**
   * Whether Admin can ask this server anything (`modules/server-control`). No longer hides a row: Backups is always in
   * the sidebar, and its page says why it has nothing to show and what would change that. Kept so callers compile.
   */
  serverActions?: boolean;
  /** The version this console is running ("0.1.0.166"), for the sidebar's foot; null for a build nobody stamped. */
  release: string | null;
  /** The first-run steps while the workspace is still starting; null once it is past them. */
  start: readonly GuideStep[] | null;
  counts: Readonly<Record<string, number>>;
  admin: { email: string; name: string | null; orgName: string; role: string; image: string | null };
  children: ReactNode; searchEntries: SearchEntry[]; bugReports: boolean;
}) {
  const pathname = usePathname();
  const page = pageOf(pathname);
  const { pref: themePref, setPref: setThemePref } = useTheme(themeConfig);
  // One Help, in the sidebar's foot where every product keeps it; the `?` key opens the same one.
  const [helpOpen, setHelpOpen] = useState(false);
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(/Mac|iPhone|iPad/.test(navigator.platform)), []);
  const row = (area: (typeof AREAS)[number]) => ({
    href: area.href, label: area.label, icon: area.icon, active: page.area === area.id, badge: counts[area.href],
  });
  // Home, then the company's side and the machine's side, under the words every product's settings use.
  const groups: ProductRailGroup[] = [
    { items: AREAS.filter((area) => !area.group).map(row) },
    ...AREA_GROUPS.map((group) => ({ id: group.id, label: group.label, items: AREAS.filter((area) => area.group === group.id).map(row) })),
  ];
  const destinations = groups.flatMap(group => group.items);
  return <>
    {/* The suite's one rail (ProductRail), arranged as every den product's is: the lockup and the app switcher, the
        bell in the head and the phone bar, search over the rows, then Report a bug and the theme in the foot. */}
    <ProductRail
      app="management"
      home="/"
      groups={groups}
      // Kept from before the shared rail, so a saved width and collapse survive.
      storageKey="admin:sidebar"
      skipTo="#main-content"
      search="Search"
      bell={(placement) => <ConsoleBell placement={placement} />}
      account={{ email: admin.email, name: admin.name, image: admin.image, profileHref: "/profile", role: admin.role === "owner" ? "Workspace owner" : "Read-only access", signOutAction: "/api/auth/signout" }}
      bugReport={bugReports ? { route: page.label } : undefined}
      // One row of small tools ("put the help beside the theme switcher, same style"): the suite's
      // appearance control on Admin's stored preference, Help as the same icon control, and the version this
      // console runs, which opens Updates. In the icon column the two controls stack and the version steps aside.
      footerExtra={({ collapsed }) => <div className={collapsed ? "grid justify-items-center gap-1" : "flex items-center gap-1"}>
        <ThemeMenu value={themePref} onValueChange={setThemePref} />
        <Help icon title={`${page.label} help`} about={pageAbout(pathname)} shortcuts={[everywhere(goToLetters(destinations), { mac })]} open={helpOpen} onOpenChange={setHelpOpen} />
        {!collapsed && <span className="flex-1" />}
        {release && !collapsed && <Link href="/products#updates" className={buttonClass({ variant: "ghost", size: "xs" })} title="The version this console is running. Open Products for updates.">Version {release}</Link>}
      </div>}
    />
    <main className="fx-shell-main" id="main-content" tabIndex={-1}><ConsoleKeys entries={searchEntries} destinations={destinations} hidden={installCodes ? [] : ["/cli-access"]} onHelp={() => setHelpOpen(true)} />{start && <StartGuide steps={start} pathname={pathname} />}<div className="console-page">{children}</div></main>
  </>;
}
