"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { apiFetch } from "@codefox/shared/http/client.ts";
import { hrefWith } from "@codefox/shared/list/params.ts";
import type { AccountFace } from "@codefox/shared/contracts/people-profile.ts";
import { SuiteKeys, type PaletteCommand, type PaletteSource } from "@/packages/brand/react/CommandPalette";
import { BackgroundStatus } from "@/packages/brand/react/BackgroundWork";
import { Icon } from "@/packages/brand/react/icons";
import { goToLetters, isMac, openPalette } from "@/packages/brand/react/keys";
import { safeLocal } from "@/packages/brand/react/storage";
import { isPathActive, type RailSection as RailBlock } from "@/packages/brand/react/Rail";
import { ProductRail } from "@/packages/brand/react/ProductRail";
import { everywhere, type ShortcutSection } from "@/packages/brand/react/shortcuts";
import { thingsGroup } from "@/packages/brand/react/Things";
import { AskDrawer } from "@/components/ask/AskBox";
import type { Turn } from "@/components/ask/AskPanel";
import { AskIcon, BriefcaseIcon, ChevronIcon, HomeIcon, PageIcon, PlusIcon, SearchIcon, SettingsIcon, ShareIcon, TrashIcon } from "@/components/icons";
import { SCREEN_GROUP, useScreenCommands } from "@/components/pages/page-commands";
import { createUntitledPageAction } from "@/components/pages/quick-actions";
import { createLinkedPageAction } from "@/app/(app)/actions";
import { SpaceMark, thingOf } from "@/components/spaces/SpaceMark";
import { toastError } from "@/packages/brand/react/Toaster";
import type { SearchResults } from "@/lib/search/query";
import type { SpaceMark as Mark } from "@/lib/spaces/look";
import { aboutScreen, screenShortcuts } from "./help-about";
import type { SuiteBellSource } from "@/packages/brand/react/SuiteBell";
import { InboxBell } from "./InboxBell";
import { NewSpaceDialog, type NewSpaceType } from "./NewSpaceDialog";
import { filterSpaces, NO_SPACE_FILTER, SpaceFilterButton, SpaceFilterPanel, type SpaceFilterState } from "./SpaceFilter";
import { SETTINGS_HOME } from "@/lib/settings/pages";
import { PageTree, type TreeSpace } from "./PageTree";
import { useRailTrees, type ScreenTree } from "./rail-trees";
import { roomsRows } from "./rooms-row";
import { inSentence, railSections, type RailSection } from "./rail-sections";
import { pinnedBottom, pinnedTop, RAIL_SCROLLER } from "./rail-scroll";

/**
 * Library's chrome: the suite's rail with one section per space type, in the organisation's order and
 * words. A type that shows every space draws them with their page trees; a capped type shows pinned, then
 * recent, the space on screen always, then an All row.
 * The palette asks the server for pages by title and by text: no screen carries every page, and the rail
 * holds only the trees it draws (rail-trees.ts). Everything handed in was already filtered by access on
 * the server.
 */

const FOUND = "Found in pages";
const ASK = "Ask your documents";
const RECENTLY = "Recently opened";
const CREATE = "Create";
const NEW = "New page in";
const ROOMS = "Rooms";
const IN_SPACES = "In your spaces";

/**
 * The first source, so a page it lists is not found again under "Found in pages" (the palette keeps one
 * row per address).
 */
export const pagesSourceFor = (): PaletteSource => async (term, signal) => {
  const q = term.trim();
  if (!q) return [];
  const named = await apiFetch<{ pages: Array<{ id: string; title: string; space: { name: string } }> }>(`/api/pages/titles?q=${encodeURIComponent(q)}`, { signal }).catch((error: unknown) => {
    if (!signal?.aborted) toastError("Could not search the pages", error, { id: "lib-palette-search" });
    return null;
  });
  return (named?.pages ?? []).map((p) => ({ id: `page:${p.id}`, group: IN_SPACES, label: p.title, hint: p.space.name, icon: <PageIcon />, href: `/p/${p.id}` }));
};

/**
 * The best few text matches, and the way to all of them. The palette drops a found row that goes to the
 * same address as a listed one, so a listed page (`listed`) found by its text alone is opened by `open`
 * rather than by an address. The way to the search page is `uncounted`, and with nothing found there is no
 * row at all, so the palette says nothing matched.
 */
export const searchSourceFor = (
  listed: (id: string) => boolean,
  open?: (href: string) => void,
  write?: () => { space: string; make: (title: string) => void } | null,
): PaletteSource => async (term, signal) => {
  const q = term.trim();
  if (q.length < 2) return [];
  const found = await apiFetch<SearchResults>(`/api/search?q=${encodeURIComponent(q)}`, { signal }).catch((error: unknown) => {
    if (!signal?.aborted) toastError("Could not search the pages", error, { id: "lib-palette-search" });
    return null;
  });
  if (!found) return [];
  if (found.total === 0) {
    const at = write?.();
    return at ? [{ id: "create:titled", group: CREATE, label: `New page “${q}”`, hint: `In ${at.space}`, icon: <PlusIcon />, search: [term], run: () => at.make(q) }] : [];
  }
  const all = `/search?q=${encodeURIComponent(q)}`;
  const twice = (h: { id: string; title: string }) => listed(h.id) && h.title.toLowerCase().includes(q.toLowerCase());
  return [
    ...found.hits.filter((h) => !twice(h)).map((h) => ({
      id: `found:${h.id}`,
      group: FOUND,
      label: h.title,
      hint: h.snippet.map((p) => p.text).join("") || h.space.name,
      icon: <PageIcon />,
      search: [term],
      ...(open && listed(h.id) ? { run: () => open(`/p/${h.id}`) } : { href: `/p/${h.id}` }),
    })),
    // The way to every match comes after the matches: its own words do not hold the term, or the palette would rank it
    // over each page found by its text (it scores a label over the words a row answers to).
    { id: "found:all", group: FOUND, label: found.total > 1 ? `See all ${found.total} pages that match` : "Open this search on the Search page", hint: "With what matched, and filters", icon: <SearchIcon />, search: [term], href: all, uncounted: true },
  ];
};

/**
 * Offered once the words could be a question (two words or more), and named Library's so it is never taken
 * for the suite's own agent.
 */
export const askSourceFor = (ask: (question: string) => void): PaletteSource => async (term) => {
  const q = term.trim();
  if (q.split(/\s+/).length < 2) return [];
  return [{ id: "ask:typed", group: ASK, label: `Ask your documents: “${q}”`, hint: "An answer from your pages, with its sources", icon: <AskIcon />, search: [term], run: () => ask(q) }];
};

/** The headings stay pinned as the rail scrolls (globals.css), so this measures from under them. */
function goToSection(head: HTMLElement, bodyId: string) {
  const scroller = head.closest<HTMLElement>(RAIL_SCROLLER);
  const body = scroller?.querySelector<HTMLElement>(`#${CSS.escape(bodyId)}`);
  if (!scroller || !body) return;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const under = pinnedTop(scroller) + head.parentElement!.offsetHeight;
  // A capped group's body steps aside for its rows (display: contents), so it is measured by its first row: a box
  // round all of them would take in the All row where it waits at the rail's foot, and scroll short of the rest.
  const first = body.querySelector<HTMLElement>('[tabindex="0"], a');
  const top = (first && getComputedStyle(body).display === "contents" ? first : body).getBoundingClientRect().top;
  scroller.scrollBy({ top: top - scroller.getBoundingClientRect().top - under, behavior: still ? "auto" : "smooth" });
  first?.focus({ preventScroll: true });
}

const PINNED_ALL = ".lib-things[data-pin-all]:not([hidden]) > [data-rail-rows] > .fx-rail-link:last-child";

function boxOf(el: Element): DOMRect {
  if (getComputedStyle(el).display !== "contents") return el.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(el);
  return range.getBoundingClientRect();
}

/**
 * Waits two frames, as the rail does before it puts back a stored collapse, so it measures the rail that
 * stays. In the icon column (`column`) it starts from the top, so a scroll the open rail made is not left
 * behind.
 */
function CurrentInView({ scope, pathname, current = null, column = false }: { scope: string; pathname: string; current?: string | null; column?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const scroller = ref.current?.closest<HTMLElement>(RAIL_SCROLLER);
        if (!scroller) return;
        if (column) scroller.scrollTop = 0;
        const row = scroller.querySelector<HTMLElement>(`${scope} [aria-current="page"]`);
        if (!row || row.matches(PINNED_ALL)) return;
        const box = row.getBoundingClientRect();
        const view = scroller.getBoundingClientRect();
        const top = pinnedBottom(scroller);
        const bottom = view.bottom - (column ? 1 : 2) * box.height;
        if (box.top >= top && box.bottom <= bottom) return;
        scroller.scrollTop += box.top - top - (bottom - top) / 3;
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [scope, pathname, current, column]);
  return <span ref={ref} hidden />;
}

/**
 * Marks what is pinned as the rail scrolls (`data-stuck`: "top" or "bottom") for globals.css, and gives
 * the headings the line they stick at (`--lib-rail-pin`) and the All row's height at the foot
 * (`--lib-rail-all`). It runs before paint, and before PageTree scrolls the row on screen into view under
 * them. A row the keyboard reaches under what is pinned comes out from under it.
 */
function StuckEdges() {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const scroller = ref.current?.closest<HTMLElement>(RAIL_SCROLLER);
    if (!scroller) return;
    const mark = () => {
      scroller.style.setProperty("--lib-rail-pin", `${pinnedTop(scroller)}px`);
      const foot = scroller.getBoundingClientRect().bottom;
      // The All row the foot keeps, and the row above it: while that row runs on under it, its group is below.
      const all = scroller.querySelector<HTMLElement>(PINNED_ALL);
      const before = all?.previousElementSibling?.getBoundingClientRect();
      const allBox = all?.getBoundingClientRect();
      if (all && allBox && before && before.bottom > allBox.top + 1) all.dataset.stuck = "bottom";
      else if (all) delete all.dataset.stuck;
      scroller.style.setProperty("--lib-rail-all", all ? `${Math.round(allBox!.height)}px` : "0px");
      const parts = [...scroller.querySelectorAll<HTMLElement>(".lib-tree-head, .lib-rail-body")];
      parts.forEach((head, i) => {
        if (!head.matches(".lib-tree-head")) return;
        const box = head.getBoundingClientRect();
        const above = parts[i - 1];
        const below = head.nextElementSibling;
        // An open space's row sticks under its heading (den-v9.css): at the heading's own height, so no sliver shows between.
        if (below instanceof HTMLElement) below.style.setProperty("--lib-tree-head-h", `${Math.round(box.height)}px`);
        const stuck =
          above && boxOf(above).bottom > box.top + 1 && box.bottom >= foot - 1 - (all?.dataset.stuck ? allBox!.height : 0) ? "bottom" : below && boxOf(below).top < box.bottom - 1 ? "top" : null;
        if (stuck) head.dataset.stuck = stuck;
        else delete head.dataset.stuck;
      });
    };
    // The browser brings a focused row into the scroller, but not out from under what is pinned at its top, or at its foot
    // (the last heading and the All row waiting there).
    const reveal = (event: FocusEvent) => {
      const row = event.target as HTMLElement;
      if (!row.closest("[data-rail-section]") || row.closest('.lib-tree-head, .lib-tree-space[aria-expanded="true"], [data-stuck]') || !row.matches(":focus-visible")) return;
      const box = row.getBoundingClientRect();
      const under = pinnedBottom(scroller) - box.top;
      if (under > 0) scroller.scrollTop -= under;
      const foot = Math.min(...[...scroller.querySelectorAll<HTMLElement>('[data-stuck="bottom"]')].map((el) => el.getBoundingClientRect().top), scroller.getBoundingClientRect().bottom);
      if (under <= 0 && box.bottom > foot) scroller.scrollTop += box.bottom - foot;
    };
    mark();
    scroller.addEventListener("scroll", mark, { passive: true });
    scroller.addEventListener("focusin", reveal);
    const resized = new ResizeObserver(mark);
    resized.observe(scroller);
    const fixed = scroller.firstElementChild;
    if (fixed) resized.observe(fixed);
    for (const body of scroller.querySelectorAll(".lib-rail-body:not([data-pin-all]), .lib-rail-body[data-pin-all] .fx-rail-link")) resized.observe(body);
    return () => {
      scroller.removeEventListener("scroll", mark);
      scroller.removeEventListener("focusin", reveal);
      resized.disconnect();
    };
  }, []);
  return <span ref={ref} hidden />;
}

/** Folding is remembered in this browser; a section opens again whenever the page on screen is in it. */
function SectionHead({ id, label, open, onToggle, last, children }: { id: string; label: string; open: boolean; onToggle: () => void; last: boolean; children?: ReactNode }) {
  const bodyId = `lib-rail-${id}`;
  return (
    <div className={`lib-tree-head${last ? " lib-tree-head-last" : ""}`}>
      <button
        type="button"
        className="lib-tree-label lib-tree-fold"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={(e) => {
          const head = e.currentTarget;
          onToggle();
          if (!open) requestAnimationFrame(() => goToSection(head, bodyId));
        }}
      >
        {label}
        <span className="lib-tree-fold-chevron" aria-hidden>
          <ChevronIcon size={12} />
        </span>
      </button>
      {children && <span className="lib-tree-actions">{children}</span>}
    </div>
  );
}

const CLOSED = "library:rail-closed";

const DESK = "(min-width: 900px)";

/** Whether the rail's desk layout is on (900px up, Rail's own breakpoint); null until the browser has said. */
function useDesk(): boolean | null {
  const [desk, setDesk] = useState<boolean | null>(null);
  useEffect(() => {
    const mql = window.matchMedia(DESK);
    const on = () => setDesk(mql.matches);
    on();
    mql.addEventListener("change", on);
    return () => mql.removeEventListener("change", on);
  }, []);
  return desk;
}

/** The fixed rows' g letters, claimed, so one appearing (Shared with me) never moves another (ruling D). */
const FIXED_KEYS: Record<string, string> = { "/": "h", "/rooms": "o", [SETTINGS_HOME]: "s", "/shared": "w" };

export interface ShellType extends NewSpaceType {
  /** null: the rail shows every space; N: that many, then "All <plural> · N". */
  railCap: number | null;
  goLetters: boolean;
}

export interface ShellSpace extends TreeSpace {
  kind: string;
  /** Its type's key; null for a personal space. */
  typeKey: string | null;
  /** A personal space that is someone else's (an agent's the viewer owns): opened from All spaces, never drawn in the rail. */
  anothers?: boolean;
  mark: Mark;
  createdAt?: string;
}

/**
 * A chord is one cap: Help reads the caps of a row as alternatives, so three caps would say "Ctrl or Shift
 * or ↑".
 */
const TREE_KEYS: ShortcutSection = {
  title: "In the page tree",
  rows: [
    { keys: ["↑", "↓"], label: "Move between items" },
    { keys: ["→", "←"], label: "Open or close an item" },
    { keys: ["Ctrl Shift ↑"], label: "Move a page up (⌘ on a Mac)" },
    { keys: ["Ctrl Shift ↓"], label: "Move a page down" },
    { keys: ["Ctrl Shift →"], label: "Move a page into the one above it" },
    { keys: ["Ctrl Shift ←"], label: "Move a page out of its parent" },
  ],
};

const spacesHref = (type: string, more: Record<string, string | null> = {}) => hrefWith("/spaces", { type, ...more });

function groupOf(section: RailSection<ShellType, ShellSpace>, spaces: readonly ShellSpace[], order: { pinned: string[]; recent: string[]; current: string | null; typeOnScreen: string | null; allHref?: string }) {
  const type = section.type!;
  return thingsGroup({
    id: `type:${type.key}`,
    label: type.plural,
    plural: inSentence(type.plural),
    things: spaces.map((s) => thingOf(s, { search: [type.singular] })),
    pinned: order.pinned,
    recent: order.recent,
    current: order.current,
    cap: type.railCap ?? undefined,
    allHref: order.allHref ?? spacesHref(type.key),
    allActive: order.typeOnScreen === type.key,
  });
}

function allHrefOf(key: string, filter: SpaceFilterState): string | undefined {
  return filter.open ? spacesHref(key, { q: filter.text.trim() || null, access: filter.access === "all" ? null : filter.access }) : undefined;
}

export function LibraryShell({
  user,
  face,
  types,
  spaces,
  pinned = [],
  recent = [],
  tree,
  bugReports,
  sharedWithMe = 0,
  waiting = 0,
  inbox,
  settings,
  recents = [],
  rooms = [],
  ask = false,
  children,
}: {
  user: { email: string; name: string; role: string; roleLabel: string };
  face?: AccountFace;
  types: ShellType[];
  spaces: ShellSpace[];
  pinned?: string[];
  recent?: string[];
  /** The space the screen is in and its tree, when its section draws one: the only pages the screen carries. */
  tree: ScreenTree;
  bugReports: boolean;
  waiting?: number;
  /** Where the bell reads the notices: the suite's inbox in Admin while connected, else Library's own (`inboxSourceFromEnv`). */
  inbox: SuiteBellSource;
  /** Whether this person has any page of Settings here. */
  settings: boolean;
  /** How many pages colleagues have shared with this person (§8.4): the rail's "Shared with me" row always shows, with this count when some are. */
  sharedWithMe?: number;
  recents?: ReadonlyArray<{ id: string; title: string; spaceName: string }>;
  rooms?: Array<{ id: string; name: string; space: string }>;
  ask?: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const chosenType = useSearchParams().get("type");
  const typeOnScreen = pathname === "/spaces" ? chosenType : null;
  const [helpOpen, setHelpOpen] = useState(false);
  const [asking, setAsking] = useState<{ open: boolean; question?: string; n: number }>({ open: false, n: 0 });
  const [askTurns, setAskTurns] = useState<Turn[]>([]);
  const askOf = useRef((question?: string) => {
    if (question) setAskTurns([]);
    setAsking((was) => ({ open: true, question, n: question ? was.n + 1 : was.n }));
  });
  // One work status, in whichever bar is drawn: the page's top bar from 900px up, the phone's bar below it.
  // Until the browser has said which, both are drawn and CSS shows one (styles/den-v9.css); then only that bar's.
  const desk = useDesk();
  const barEnd = (bar: "desk" | "phone") => desk === null || desk === (bar === "desk");
  const rows = [
    { href: "/", label: "Home", icon: <HomeIcon />, active: pathname === "/", ...(waiting > 0 ? { badge: waiting > 99 ? "99+" : String(waiting) } : {}) },
    // Somebody whose account is Admin's and who manages nothing here has no settings: their face leads to their profile.
    ...(settings ? [{ href: SETTINGS_HOME, label: "Settings", icon: <SettingsIcon />, active: isPathActive(pathname, "/settings") }] : []),
  ];
  rows.splice(settings ? -1 : rows.length, 0, ...roomsRows(pathname));
  rows.splice(1, 0, { href: "/shared", label: "Shared with me", icon: <ShareIcon size={18} />, active: isPathActive(pathname, "/shared"), ...(sharedWithMe > 0 ? { badge: sharedWithMe > 99 ? "99+" : String(sharedWithMe) } : {}) });
  const fixed = rows.map((r) => ({ ...r, key: FIXED_KEYS[r.href] }));

  const sections = useMemo(() => railSections(types, spaces), [types, spaces]);
  const [filter, setFilter] = useState(NO_SPACE_FILTER);
  // Ruling D: g letters on the fixed rows and the spaces of a type that shows every one and gives letters (the team
  // spaces); a capped group's rows take none (canon 4.2). They take the next free letters in the order they were made,
  // so a letter never moves once given.
  const lettered = useMemo(() => sections.filter((x) => x.letters).flatMap((x) => x.spaces), [sections]);
  const letterOf = useMemo(() => {
    const byAge = [...lettered].sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
    const letters = goToLetters([...fixed, ...byAge.map((s) => ({ label: s.name, href: `/s/${s.slug}` }))]);
    return new Map([...letters].map(([letter, d]) => [d.href, letter]));
  }, [lettered, fixed]); // eslint-disable-line react-hooks/exhaustive-deps
  const spaceRows = sections
    .filter((x) => !x.capped)
    .flatMap((x) => x.spaces.map((s) => ({ href: `/s/${s.slug}`, label: s.name, icon: <SpaceMark mark={s.mark} name={s.name} slug={s.slug} size="rail" />, search: ["space", ...(x.type ? [x.type.singular] : [])], key: (x.letters && letterOf.get(`/s/${s.slug}`)) || (false as const) })));

  const rail = useRailTrees(tree, pathname);
  const currentPageId = /^\/p\/([^/]+)/.exec(pathname)?.[1];
  const pageSpace = currentPageId ? rail.spaceOf(currentPageId) : undefined;
  const currentSpace = spaces.find((s) => pathname === `/s/${s.slug}` || pathname.startsWith(`/s/${s.slug}/`)) ?? spaces.find((s) => s.id === pageSpace);
  const current = currentSpace ? `/s/${currentSpace.slug}` : null;
  const hrefOf = useMemo(() => new Map(spaces.map((s) => [s.id, `/s/${s.slug}`])), [spaces]);
  const pinnedHrefs = pinned.map((id) => hrefOf.get(id)).filter((h): h is string => !!h);
  const recentHrefs = recent.map((id) => hrefOf.get(id)).filter((h): h is string => !!h);

  const [closed, setClosed] = useState<string[]>([]);
  useEffect(() => {
    try {
      const stored: unknown = JSON.parse(safeLocal.get(CLOSED) ?? "[]");
      if (Array.isArray(stored)) setClosed(stored.filter((x): x is string => typeof x === "string"));
    } catch {
      setClosed([]);
    }
  }, []);
  const toggleSection = (id: string) =>
    setClosed((was) => {
      const next = was.includes(id) ? was.filter((x) => x !== id) : [...was, id];
      safeLocal.set(CLOSED, JSON.stringify(next));
      return next;
    });

  // Ctrl+K's New page, made in one step: in the space on screen when the person may write there, else their own
  // personal space, else their first such space. An agent's personal space they manage (`anothers`) is never the default.
  const newPageSpace = currentSpace?.canEdit ? currentSpace : spaces.find((s) => s.canEdit && s.kind === "personal" && !s.anothers) ?? spaces.find((s) => s.canEdit && !s.anothers);

  const cappedGroups = useMemo(
    () => sections.filter((x) => x.capped).map((x) => ({ type: x.type!, group: groupOf(x, x.spaces, { pinned: pinnedHrefs, recent: recentHrefs, current, typeOnScreen }) })),
    [sections, pinnedHrefs.join(), recentHrefs.join(), current, typeOnScreen], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const screenCommands = useScreenCommands();
  const commands = useMemo<PaletteCommand[]>(() => {
    const newIn = (spaceId: string) =>
      void createUntitledPageAction(spaceId, null).then(
        (r) => (r.id ? router.push(`/p/${r.id}?new=1`) : toastError("The page was not made", new Error(r.error ?? "Could not make the page."))),
        (error) => toastError("The page was not made", error),
      );
    return [
      ...screenCommands,
      ...recents.map((p) => ({ id: `page:${p.id}`, group: RECENTLY, label: p.title, hint: p.spaceName, icon: <PageIcon />, href: `/p/${p.id}` })),
      ...(newPageSpace && !screenCommands.some((c) => c.id === "screen:new") ? [{ id: "create:page", group: CREATE, label: "New page", hint: `In ${newPageSpace.name}`, icon: <PlusIcon />, run: () => newIn(newPageSpace.id) }] : []),
      { id: "create:space", group: CREATE, label: "New space", hint: "A place for a team's or a client's pages", icon: <PlusIcon />, search: ["create add space team client"], href: "/spaces?new=1" },
      { id: "go:trash", group: "Pages", label: "Trash", hint: "Deleted pages and spaces, to restore", icon: <TrashIcon />, search: ["deleted restore bin undo recover"], href: "/trash" },
      ...(ask ? [{ id: "ask:open", group: ASK, label: "Ask your documents", hint: "An answer from your company's pages, with its sources", icon: <AskIcon />, search: ["ask question answer ai pages library"], run: () => askOf.current() }] : []),
      ...cappedGroups.flatMap(({ type, group }) =>
        group.destinations.map((d) => ({
          id: `space:${d.href}`,
          group: type.plural,
          label: d.label,
          hint: d.href.startsWith("/spaces?") ? undefined : type.singular,
          icon: d.icon,
          search: [...(d.search ?? []), "space"],
          href: d.href,
        })),
      ),
      ...rooms.map((r) => ({ id: `room:${r.id}`, group: ROOMS, label: r.name, hint: r.space, icon: <BriefcaseIcon />, href: `/rooms/${r.id}`, search: ["room data deal"] })),
      ...spaces
        .filter((s) => s.canEdit && s.kind !== "mirrored" && !s.anothers)
        .map((s) => ({ id: `new:${s.id}`, group: NEW, label: `New page in ${s.name}`, icon: <PlusIcon />, search: ["create add write"], run: () => newIn(s.id) })),
    ];
  }, [spaces, recents, cappedGroups, newPageSpace, rooms, screenCommands, router, ask]);
  // What the palette already lists by title, read when a search returns (a ref, so the source stays one function).
  const listedIds = useRef(new Set<string>());
  listedIds.current = new Set(recents.map((p) => p.id));
  // A page picked in the palette opens in full: the palette is the way to go somewhere, not to read beside.
  const goTo = useRef((href: string) => router.push(href));
  goTo.current = (href) => router.push(href);
  const pagesSource = useMemo(() => pagesSourceFor(), []);
  const writeIn = useRef<{ space: string; make: (title: string) => void } | null>(null);
  writeIn.current = newPageSpace
    ? {
        space: newPageSpace.name,
        make: (title) =>
          void createLinkedPageAction(newPageSpace.id, title).then(
            (r) => r?.error && toastError("The page was not made", new Error(r.error)),
            (error) => toastError("The page was not made", error),
          ),
      }
    : null;
  const searchSource = useMemo(() => searchSourceFor((id) => listedIds.current.has(id), (href) => goTo.current(href), () => writeIn.current), []);
  const askSource = useMemo(() => askSourceFor((question) => askOf.current(question)), []);
  const typeName = types.find((t) => t.key === typeOnScreen)?.plural ?? null;
  const screen = pathname.startsWith("/p/") ? "Page" : pathname.startsWith("/s/") ? "Space" : pathname === "/spaces" ? (typeName ?? "All spaces") : pathname === "/trash" ? "Trash" : (rows.find((r) => r.active)?.label ?? null);
  // Help: what this screen shows, the suite's keys with the rail's g letters, and Library's own.
  // Each space in its own name, and only the keys that work on this screen (the ones it registered).
  const helpSpace = (slug: string) => {
    const s = spaces.find((x) => x.slug === slug);
    return s ? { name: s.name, kind: s.kind, type: types.find((t) => t.key === s.typeKey)?.singular ?? null } : null;
  };
  const about = aboutScreen(pathname, { space: helpSpace });
  const screenKeys = screenShortcuts(pathname, screenCommands);
  const ownKeys: ShortcutSection[] = [...(screenKeys ? [screenKeys] : []), TREE_KEYS];
  const help = {
    about: about ? <p>{about}</p> : null,
    shortcuts: [everywhere(goToLetters([...fixed, ...spaceRows]), { mac: isMac() }), ...ownKeys],
    open: helpOpen,
    onOpenChange: setHelpOpen,
  };
  const cappedPlurals = cappedGroups.map((g) => g.type.plural);

  // The filter narrows what is drawn in every section, never which letter a space has.
  const drawn = sections.map((x, i) => ({ ...x, shown: filterSpaces(x.spaces, filter), first: i === 0 }));
  const total = drawn.reduce((n, x) => n + x.spaces.length, 0);
  const shownCount = drawn.reduce((n, x) => n + x.shown.length, 0);
  const visible = drawn.filter((x) => x.first || x.shown.length > 0);
  const iconColumn = sections.filter((x) => !x.capped).flatMap((x) => x.spaces).map((s) => ({
    href: `/s/${s.slug}`,
    label: s.name,
    icon: <SpaceMark mark={s.mark} name={s.name} slug={s.slug} size="rail" />,
    active: currentSpace?.id === s.id,
    key: false as const,
  }));
  const allSpaces = { href: "/spaces", label: "All spaces", icon: <Icon name="list" />, active: pathname === "/spaces" && !typeOnScreen, key: false as const };
  // Each section is a block among the rail's groups, after its fixed rows and inside the nav that scrolls (space.css
  // pins the fixed rows and lets each block's wrapper step aside, so the headings stay siblings in the scroller: they
  // stick to it, the last to its foot). A capped type's rows are the rail's own (`rows`), under the section's heading.
  const blocks: RailBlock[] = visible.map((x, i) => ({
    id: `section:${x.id}`,
    section: ({ collapsed, rows }) => {
      if (collapsed)
        return (
          <>
            {x.first && <div className="lib-rail-spaces">{rows({ label: "Spaces", items: [...iconColumn, allSpaces] })}</div>}
            {x.capped && <div className="lib-rail-spaces lib-rail-things">{rows(groupOf(x, x.spaces, { pinned: pinnedHrefs, recent: recentHrefs, current, typeOnScreen }).group)}</div>}
            {x.first && <CurrentInView scope=".lib-rail-spaces" pathname={pathname} current={current} column />}
          </>
        );
      const holdsCurrent = !!currentSpace && x.spaces.includes(currentSpace);
      const open = !closed.includes(x.id) || holdsCurrent;
      return (
        <>
          <SectionHead id={x.id} label={x.label} open={open} onToggle={() => toggleSection(x.id)} last={i === visible.length - 1 && i > 0}>
            {x.first && (
              <>
                <SpaceFilterButton state={filter} onChange={setFilter} />
                <NewSpaceDialog compact types={types} mayMirror={user.role === "admin"} />
              </>
            )}
          </SectionHead>
          {x.first && <SpaceFilterPanel state={filter} onChange={setFilter} shown={shownCount} total={total} />}
          <div id={`lib-rail-${x.id}`} className={`lib-rail-body${x.capped ? " lib-things" : ""}`} data-pin-all={x.capped && i === visible.length - 1 ? "" : undefined} hidden={!open}>
            {x.capped ? (
              rows(groupOf(x, x.shown, { pinned: pinnedHrefs, recent: recentHrefs, current, typeOnScreen, allHref: allHrefOf(x.type!.key, filter) }).group)
            ) : (
              <PageTree
                label={x.label}
                spaces={x.shown.map((s) => ({ ...s, letter: x.letters ? letterOf.get(`/s/${s.slug}`) : undefined, hasPages: rail.trees.has(s.id) ? rail.trees.get(s.id)!.length > 0 : s.hasPages }))}
                pages={x.shown.flatMap((s) => rail.trees.get(s.id) ?? [])}
                load={rail.load}
              />
            )}
          </div>
          {x.first && <div className="lib-things">{rows({ items: [allSpaces] })}</div>}
          {x.first && <StuckEdges />}
          {x.capped && open && <CurrentInView scope={`[id="lib-rail-${x.id}"]`} pathname={pathname} current={current} />}
        </>
      );
    },
  }));

  return (
    <>
      {/* The first stop for a keyboard: straight past the rail and the top bar to the page. */}
      <a className="lib-skip" href="#lib-content">
        Skip to the page
      </a>
      <ProductRail
        app="library"
        home="/"
        // The rail's saved width and collapse, kept under the key it always had.
        storageKey="library:sidebar"
        groups={[{ items: fixed }, ...blocks]}
        account={{
          email: user.email,
          name: face?.name || user.name,
          image: face?.image ?? null,
          profileHref: face?.profileHref ?? "/settings/account",
          profileLabel: face?.profileHref ? undefined : "Your settings",
          role: user.roleLabel,
          signOutAction: "/api/auth/logout",
        }}
        search="Search pages"
        bell={(placement) =>
          placement === "rail" ? (
            <InboxBell placement="rail" waiting={waiting} source={inbox} />
          ) : (
            <>
              {barEnd("phone") && <BackgroundStatus />}
              <button type="button" className="fx-menu-btn" aria-label="Search" onClick={() => openPalette()}>
                <SearchIcon size={20} />
              </button>
              <InboxBell placement="bar" waiting={waiting} source={inbox} />
            </>
          )
        }
        help={help}
        bugReport={bugReports ? { route: screen } : undefined}
      />
      <main className="fx-shell-main">
        <header className="lib-topbar">
          {barEnd("desk") && <BackgroundStatus />}
        </header>
        <span id="lib-content" tabIndex={-1} className="lib-content-start" />
        {children}
      </main>
      {ask && <AskDrawer key={asking.n} open={asking.open} onClose={() => setAsking((was) => ({ ...was, open: false }))} question={asking.question} asked={!!asking.question} turns={askTurns} setTurns={setAskTurns} />}
      <SuiteKeys
        destinations={[...fixed, ...spaceRows.map((d) => ({ ...d, active: pathname === d.href }))]}
        commands={commands}
        groups={[SCREEN_GROUP, RECENTLY, CREATE, ASK, "Pages", ...cappedPlurals, ROOMS, IN_SPACES, NEW, FOUND]}
        idleHidden={[...cappedPlurals, ROOMS, IN_SPACES, NEW]}
        sources={ask ? [pagesSource, searchSource, askSource] : [pagesSource, searchSource]}
        recentKey="library:palette-recent"
        navigate={(href) => router.push(href)}
        shortcuts={ownKeys}
        onHelp={() => setHelpOpen(true)}
      />
    </>
  );
}
