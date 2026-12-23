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
import { TodayButton } from "@/components/today-button";
import { AREAS, AREA_GROUPS, pageOf } from "@/lib/console-navigation";

interface GuideStep { id: string; label: string; href: string; done: boolean }

/** Drawn only on a step's own page and only while the workspace is still starting. */
function StartGuide({ steps, pathname }: { steps: readonly GuideStep[]; pathname: string }) {
  const here = steps.filter(step => step.href.split("#")[0] === pathname);
  if (pathname === "/" || here.length === 0) return null;
  const current = here.find(step => !step.done) ?? here[0]!;
  // The step after this one first, then any left behind: "next" wraps only when nothing is ahead.
  const at = steps.indexOf(current);
  const next = [...steps.slice(at + 1), ...steps.slice(0, at)].find(step => !step.done);
  return <Banner tone={current.done ? "success" : "info"} live="off"
    title={`Getting started, step ${at + 1} of ${steps.length}:`}
    action={<>
      <Link href="/#start" className={buttonClass({ variant: "ghost", size: "sm" })}>All steps</Link>
      {next && <Link href={next.href} className={buttonClass({ variant: current.done ? "primary" : "secondary", size: "sm" })}>Next: {next.label}<Icon name="arrow-right" /></Link>}
    </>}>{current.label}{current.done ? ". Done." : "."}</Banner>;
}

export function ConsoleNav({ admin, counts, searchEntries, bugReports, release, start, dayPage, children }: {
  /** No longer hides a row (Backups is always in the sidebar). Kept so callers compile. */
  serverActions?: boolean;
  /** Null for a build nobody stamped. */
  release: string | null;
  /** Null once the workspace is past them. */
  start: readonly GuideStep[] | null;
  /** The Home that draws this person's whole day, where they have one. */
  dayPage: string | null;
  counts: Readonly<Record<string, number>>;
  admin: { email: string; name: string | null; orgName: string; role: string; image: string | null };
  children: ReactNode; searchEntries: SearchEntry[]; bugReports: boolean;
}) {
  const pathname = usePathname();
  const page = pageOf(pathname);
  const { pref: themePref, setPref: setThemePref } = useTheme(themeConfig);
  const [helpOpen, setHelpOpen] = useState(false);
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(/Mac|iPhone|iPad/.test(navigator.platform)), []);
  const row = (area: (typeof AREAS)[number]) => ({
    href: area.href, label: area.label, icon: area.icon, active: page.area === area.id, badge: counts[area.href],
  });
  const groups: ProductRailGroup[] = [
    { items: AREAS.filter((area) => !area.group).map(row) },
    ...AREA_GROUPS.map((group) => ({ id: group.id, label: group.label, items: AREAS.filter((area) => area.group === group.id).map(row) })),
  ];
  const destinations = groups.flatMap(group => group.items);
  return <>
    <ProductRail
      app="management"
      home="/"
      groups={groups}
      // Do not rename: a saved width and collapse are under this key.
      storageKey="admin:sidebar"
      skipTo="#main-content"
      search="Search"
      bell={(placement) => <ConsoleBell placement={placement} />}
      account={{ email: admin.email, name: admin.name, image: admin.image, profileHref: "/profile", role: admin.role === "owner" ? "Workspace owner" : "Read-only access", signOutAction: "/api/auth/signout" }}
      bugReport={bugReports ? { route: page.label } : undefined}
      footerExtra={({ collapsed }) => <div className={collapsed ? "grid justify-items-center gap-1" : "flex items-center gap-1"}>
        <ThemeMenu value={themePref} onValueChange={setThemePref} />
        <Help icon title={`${page.label} help`} about={pageAbout(pathname)} shortcuts={[everywhere(goToLetters(destinations), { mac })]} open={helpOpen} onOpenChange={setHelpOpen} />
        {!collapsed && <span className="flex-1" />}
        {release && !collapsed && <Link href="/products#updates" className={buttonClass({ variant: "ghost", size: "xs" })} title="The version this console is running. Open Products for updates.">Version {release}</Link>}
      </div>}
    />
    <main className="fx-shell-main" id="main-content" tabIndex={-1}><ConsoleKeys entries={searchEntries} destinations={destinations} onHelp={() => setHelpOpen(true)} />{start && <StartGuide steps={start} pathname={pathname} />}<div className="console-page">{children}</div></main>
    <TodayButton page={dayPage} />
  </>;
}
