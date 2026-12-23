"use client";

import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { levelChip } from "@codefox/shared/access/copy.ts";
import { ChartGantt, Clock, Gauge, Home, Lock, Search, Plus, SlidersHorizontal, Sparkles, Zap, LayoutTemplate, Table2 } from "lucide-react";
import { PUBLIC_DOCS } from "@/packages/brand/react/den-v9";
import { isPathActive } from "@/packages/brand/react/Rail";
import { ProductRail } from "@/packages/brand/react/ProductRail";
import dynamic from "next/dynamic";
import type { PaletteCommand, PaletteSource } from "@/packages/brand/react/CommandPalette";
import { SuiteBell, type SuiteBellSource } from "@/packages/brand/react/SuiteBell";
import { reloadNotificationFeeds } from "@/packages/brand/react/use-notification-feed";
import type { SuiteLink } from "@codefox/shared/apps/registry.ts";
import { MenuItem } from "@/packages/brand/react/Popover";
import { LazyMenu } from "@/components/views/configure/Lazy";
import { paletteSearchAction } from "@/app/(work)/actions";
import { goToLetters, isMac, openAssistant } from "@/packages/brand/react/keys";
import { everywhere } from "@/packages/brand/react/shortcuts";
import { helpFor } from "./help";
import { PRODUCT_NAME } from "@/lib/product";
import { ThemeSwitch } from "./ThemeSwitch";
import { ICON, ICON_RAIL, ICON_SM } from "@/components/ui/icons";
import { useEffect, useState } from "react";
import { FoldersDialog } from "./RailFolders";
import { useRailDrag } from "./rail-drag";
import { safeLocal } from "@/packages/brand/react/storage";
import { asStrings, readPending, setPendingScope, usePreference } from "./preferences";
import type { NavBoard } from "@/lib/ui/nav-boards";
import type { Folder } from "@/lib/core/workspace/folders";
import { FolderPlus } from "lucide-react";
import { BoardTile } from "./BoardTile";
import { useLive } from "@/lib/ui/live";
import { boardColour, boardIcon } from "@/lib/ui/board-look";
import { boardHref, railStorage, useFavourites, useFavouritesSync, useRailWords } from "./favourites";

// The palette and its global keys load after the page is up, not in its first paint.
const SuiteKeys = dynamic(() => import("@/packages/brand/react/CommandPalette").then((m) => m.SuiteKeys), { ssr: false });

/** The same access-checked search as /search. */
const searchRecords: PaletteSource = async (term) => {
  if (term.trim().length < 2) return [];
  const all: PaletteCommand = { id: `search:${term}`, group: "Search", label: `Search everything for “${term}”`, search: [term], href: `/search?q=${encodeURIComponent(term)}` };
  const res = await paletteSearchAction(term);
  if (!res.ok || !res.data) return [all];
  return [...res.data.map((h): PaletteCommand => ({
    id: `record:${h.id}`, group: "Records", label: h.title, hint: `${h.displayId} · ${h.where}`, search: [term, h.displayId], exact: [h.displayId], href: `/records/${h.id}`,
    icon: <BoardTile colour={boardColour(h.colourKey)} icon={boardIcon(h.typeName, h.where)} />,
  })), all];
};

export function WorkNav({ bugReports = false, source, user, boards, assistant = false, canCreate = false, hidePages = [], links = [], favourites: savedFavourites, folders: allFolders = [] }: {
  user: { email: string; name: string; role: string; owner?: boolean; image?: string | null; profileHref?: string | null }; boards: readonly NavBoard[]; assistant?: boolean;
  /** Board keys, as the server keeps them; undefined: never set. */
  favourites?: string[];
  folders?: readonly Folder[];
  source: SuiteBellSource; links?: readonly SuiteLink[];
  canCreate?: boolean;
  hidePages?: readonly string[];
  bugReports?: boolean;
}) {
  const pathname = usePathname();
  const router = useRouter();
  setPendingScope(user.email); // before any preference below reads this browser's unsent copies
  const folders = allFolders.filter((f) => !f.archived);
  useFavouritesSync(savedFavourites);
  const favourites = useFavourites(savedFavourites);
  useRailWords();
  useLive({ onNotice: reloadNotificationFeeds });
  useRailDrag(boards, folders, canCreate);
  const home = { href: "/", label: "Home", icon: <Home {...ICON_RAIL} aria-hidden />, active: pathname === "/" };
  const projects = { href: "/projects", label: "Projects", icon: <ChartGantt {...ICON_RAIL} aria-hidden />, active: isPathActive(pathname, "/projects") };
  const myTime = { href: "/time", label: "My time", icon: <Clock {...ICON_RAIL} aria-hidden />, active: isPathActive(pathname, "/time") };
  // Search is the omnibox at the top of the rail, so the page is a palette destination rather than a third
  // search control.
  const search = { href: "/search", label: "Search", icon: <Search {...ICON_RAIL} aria-hidden />, active: isPathActive(pathname, "/search") };
  const dashboards = { href: "/dashboards", label: "Dashboards", icon: <Gauge {...ICON_RAIL} aria-hidden />, active: isPathActive(pathname, "/dashboards") };
  const automations = { href: "/automations", label: "Automations", icon: <Zap {...ICON_RAIL} aria-hidden />, active: isPathActive(pathname, "/automations") };
  const boardRows = boards.map((b) => ({
    href: boardHref(b.key),
    label: b.name,
    icon: <BoardTile colour={b.colour} icon={b.icon} />,
    active: isPathActive(pathname, boardHref(b.key)),
    // Boards come and go, so none takes a `g` letter: a page's letter is the same for everyone, every day.
    key: false as const,
    // Not a badge: it sits beside the favourite star, and stays on the tile's corner when the rail folds to icons
    // (app/sechura-frame.css).
    trailing: b.private ? <span className="sx-rail-lock" title="Private board"><Lock size={12} strokeWidth={2} aria-label="Private" /></span> : undefined,
  }));
  // Favourites keep the order they were starred in; the rest stay in the rail's order (a board's place, then
  // alphabetical: lib/ui/nav-boards.ts), each in its folder or under Boards.
  const favRows = favourites.map((href) => boardRows.find((r) => r.href === href)).filter((r): r is (typeof boardRows)[number] => !!r);
  const live = new Set(folders.map((f) => f.id));
  const folderOf = new Map(boards.map((b) => [boardHref(b.key), b.folderId && live.has(b.folderId) ? b.folderId : null]));
  const restRows = boardRows.filter((r) => !favourites.includes(r.href) && !folderOf.get(r.href));
  const folderGroups = folders.map((f) => ({
    id: `folder:${f.key}`, label: f.name, collapsible: true, pinWithinGroup: true,
    items: boardRows.filter((r) => !favourites.includes(r.href) && folderOf.get(r.href) === f.id),
  })).filter((g) => g.items.length > 0 || canCreate);
  const newBoard = { href: "/boards/new", label: "New board", icon: <Plus {...ICON_RAIL} aria-hidden />, active: isPathActive(pathname, "/boards/new") };
  const settings = [{
    href: "/settings", label: "Settings", icon: <SlidersHorizontal {...ICON_RAIL} aria-hidden />,
    active: isPathActive(pathname, "/settings"),
  }];
  const newProject = { href: "/projects/new", label: "New project", icon: <Plus {...ICON_RAIL} aria-hidden />, active: isPathActive(pathname, "/projects/new") };
  // The rail's own pages first, in its order: it draws the letters from its rows, and the keys must go where they say.
  const destinations = [home, projects, myTime, dashboards, automations, ...settings, search, ...(canCreate ? [newProject, newBoard] : []), ...boardRows];
  const [helpOpen, setHelpOpen] = useState(false);
  // Labelled for this machine after hydration, so the server's first paint agrees.
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(isMac()), []);
  const shortcuts = [everywhere(goToLetters(destinations), { mac })];
  return (
    <>
      <ProductRail
        app="sechura"
        home="/"
        skipTo="#main"
        groups={[
          { items: [home, projects, myTime] },
          { id: "make", section: ({ collapsed }) => (canCreate || assistant) && (
            <div className="sx-rail-make" data-compact={collapsed || undefined}>
              {canCreate && <AddNew folders={allFolders} compact={collapsed} />}
              {assistant && (
                <button type="button" className="fx-rail-link" onClick={() => openAssistant()} aria-label={collapsed ? "Ask the assistant" : undefined} title={collapsed ? "Ask the assistant" : undefined}>
                  <span className="fx-rail-icon"><Sparkles {...ICON} aria-hidden /></span>
                  {!collapsed && <span className="fx-rail-label">Ask the assistant</span>}
                </button>
              )}
            </div>
          ) },
          ...(favRows.length ? [{ id: "favourites", label: "Favourites", items: favRows, pinWithinGroup: true }] : []),
          ...folderGroups,
          { id: "boards", label: "Boards", items: restRows, collapsible: true, pinWithinGroup: true },
          { id: "workspace", label: "Workspace", items: [dashboards, automations, ...settings] },
        ]}
        account={{ ...user, role: user.role === "guest" ? "Guest" : levelChip(user.role), signOutAction: "/api/auth/logout" }}
        storageKey={railStorage(user.email)}
        links={links}
        fadeEdges
        bell={(placement) => (
          <SuiteBell placement={placement} source={source} app="sechura" product={PRODUCT_NAME} onNavigate={(href) => router.push(href)} />
        )}
        help={{ about: <p>{helpFor(pathname ?? "/")}</p>, shortcuts, docs: `${PUBLIC_DOCS}/apps/sechura/`, open: helpOpen, onOpenChange: setHelpOpen }}
        bugReport={bugReports ? { route: pathname } : undefined}
        footerExtra={() => <ThemeSwitch />}
      />
      <SuiteKeys app="sechura" suite={links} hidePages={canCreate ? hidePages : [...hidePages, "/projects/new", "/boards/new", "/automations/new"]}
        destinations={destinations} onHelp={() => setHelpOpen(true)} sources={[searchRecords]} groups={["Records", "Search"]}
        recentKey="sechura:palette-recent" navigate={(href) => router.push(href)} />
    </>
  );
}

function AddNew({ folders, compact }: { folders: readonly Folder[]; compact: boolean }) {
  const [managing, setManaging] = useState(false);
  return (
    <>
    {managing && <FoldersDialog folders={folders} onClose={() => setManaging(false)} />}
    <LazyMenu className="fx-rail-link sx-rail-add" label="Add new" title={compact ? "Add new" : undefined} panelClass="sx-add-menu" icon={<><span className="fx-rail-icon"><Plus {...ICON_RAIL} aria-hidden /></span>{!compact && <span className="fx-rail-label">Add new</span>}</>}>
        <p className="sx-menu-head" aria-hidden>Add new</p>
        <MenuItem asChild><Link href="/projects/new"><span className="fx-menu-icon"><ChartGantt {...ICON_SM} /></span>Project</Link></MenuItem>
        <MenuItem asChild><Link href="/boards/new"><span className="fx-menu-icon"><Table2 {...ICON_SM} /></span>Board</Link></MenuItem>
        <MenuItem asChild><Link href="/dashboards"><span className="fx-menu-icon"><Gauge {...ICON_SM} /></span>Dashboard</Link></MenuItem>
        <MenuItem asChild><Link href="/automations/new"><span className="fx-menu-icon"><Zap {...ICON_SM} /></span>Automation</Link></MenuItem>
        <MenuItem asChild><Link href="/templates"><span className="fx-menu-icon"><LayoutTemplate {...ICON_SM} /></span>From a template</Link></MenuItem>
        <MenuItem onSelect={() => setManaging(true)}><span className="fx-menu-icon"><FolderPlus {...ICON_SM} /></span>Folders…</MenuItem>
    </LazyMenu>
    </>
  );
}
