"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { apiFetch } from "@codefox/shared/http/client.ts";
import type { AccountFace } from "@codefox/shared/contracts/people-profile.ts";
import { SuiteKeys, type PaletteCommand, type PaletteSource } from "@/packages/brand/react/CommandPalette";
import { BackgroundStatus } from "@/packages/brand/react/BackgroundWork";
import { BellIcon } from "@/packages/brand/react/Notifications";
import { Icon } from "@/packages/brand/react/icons";
import { goToLetters, isMac, openPalette } from "@/packages/brand/react/keys";
import { safeLocal } from "@/packages/brand/react/storage";
import { isPathActive, type RailSection as RailBlock } from "@/packages/brand/react/Rail";
import { ProductRail } from "@/packages/brand/react/ProductRail";
import { everywhere, type ShortcutSection } from "@/packages/brand/react/shortcuts";
import { thingsGroup } from "@/packages/brand/react/Things";
import { AskDrawer } from "@/components/ask/AskBox";
import type { Turn } from "@/components/ask/AskPanel";
import { AskIcon, BriefcaseIcon, ChevronIcon, GraphIcon, HomeIcon, PageIcon, PlusIcon, SearchIcon, SettingsIcon, ShareIcon } from "@/components/icons";
import { SCREEN_GROUP, useScreenCommands } from "@/components/pages/page-commands";
import { createUntitledPageAction } from "@/components/pages/quick-actions";
import { createLinkedPageAction } from "@/app/(app)/actions";
import { SpaceMark, thingOf } from "@/components/spaces/SpaceMark";
import { toastError } from "@/packages/brand/react/Toaster";
import type { SearchResults } from "@/lib/search/query";
import type { SpaceMark as Mark } from "@/lib/spaces/look";
import { aboutScreen, screenShortcuts } from "./help-about";
import { InboxBell } from "./InboxBell";
import { NewSpaceDialog, type NewSpaceType } from "./NewSpaceDialog";
import { filterSpaces, NO_SPACE_FILTER, SpaceFilterButton, SpaceFilterPanel, type SpaceFilterState } from "./SpaceFilter";
import { PageTree, type TreeSpace } from "./PageTree";
import { useRailTrees, type ScreenTree } from "./rail-trees";
import { roomsRows } from "./rooms-row";
import { inSentence, railSections, type RailSection } from "./rail-sections";
import { pinnedBottom, pinnedTop, RAIL_SCROLLER } from "./rail-scroll";

/**
 * Library's chrome, in den canon v9: the suite's dark Rail with Home and Settings and their g letters, then one section
 * per space type in the organisation's order, under the name it gave the type (0043; the owner's ruling: an
 * organisation's vocabulary is configuration, never code). Each section is one of the Rail's `groups` (a
 * `RailSection`), so the rail draws it in order in its own nav. A type that shows every space draws them with their
 * page trees; a capped type is a group of things (canon 4.2, `thingsGroup`), its rows drawn by the Rail itself
 * (`rows`): pinned, then recent, the space on screen always, then "All <plural> · N" to its collection page, with
 * faces and no g letters. The suite palette has every space the person can read and, as they type, the pages whose
 * title holds what they typed and those whose text matches (full-text search, §13.1), both asked of the server: no
 * screen carries every page, and the rail holds only the trees it draws (rail-trees.ts). The chrome around them is the
 * suite's `ProductRail`: the bell in the rail head and the phone bar, Report a bug (when this instance is wired to
 * Pulse) and Help, which `?` opens too, in the rail's foot. Where Ask is offered, Ctrl K asks from any screen: the
 * drawer is mounted here, once. Everything it is handed was already filtered by access on the server.
 */

const FOUND = "Found in pages";
const ASK = "Ask Vulpes";
/** Pages Ctrl K lists only while AI can run: what an AI wrote as you has nothing to show on a box that has none. */
const AI_ONLY_PAGES = ["/settings/ai-sessions"] as const;
const RECENTLY = "Recently opened";
const CREATE = "Create";
const NEW = "New page in";
const ROOMS = "Rooms";
const IN_SPACES = "In your spaces";

/**
 * Ctrl K's pages by name, asked of the server as the person types (the palette once held every page they can read,
 * and so did every screen): the pages whose title holds the words, under "In your spaces". It is the first source, so
 * a page it lists is not found again under "Found in pages" (the palette keeps one row per address); a page opened
 * lately is listed already, under "Recently opened", by the same id.
 */
export const pagesSourceFor = (): PaletteSource => async (term, signal) => {
  const q = term.trim();
  if (!q) return [];
  const named = await apiFetch<{ pages: Array<{ id: string; title: string; space: { name: string } }> }>(`/api/pages/titles?q=${encodeURIComponent(q)}`, { signal }).catch((error: unknown) => {
    // Said once, in the same toast as the text search's, rewritten in place as the typing goes on.
    if (!signal?.aborted) toastError("Could not search the pages", error, { id: "lib-palette-search" });
    return null;
  });
  return (named?.pages ?? []).map((p) => ({ id: `page:${p.id}`, group: IN_SPACES, label: p.title, hint: p.space.name, icon: <PageIcon />, href: `/p/${p.id}` }));
};

/**
 * The palette's round trip: the best few text matches, and the way to every one on the search page. A page the
 * palette already lists by its title (`listed`: opened lately) is not found a second time when its title holds the
 * term, so Ctrl K never draws one page twice; found by its text alone, it stays. The palette drops a found row that
 * goes where a listed one does (it compares addresses), so a listed page found by its text alone is opened by `open`
 * rather than by an address: without that no page was ever found by its text in Ctrl K. A page found by
 * its title as well (`pagesSourceFor`) keeps its address, and the palette keeps the row by name. The way to the search
 * page is not counted as a match (`uncounted`), and with nothing found there is no row at all, so the palette says
 * nothing matched ("Found in pages 1", whose one row was the search page).
 */
export const searchSourceFor = (
  listed: (id: string) => boolean,
  open?: (href: string) => void,
  /** Where a page of the typed title would be written, read as the search returns; null where this person writes nowhere. */
  write?: () => { space: string; make: (title: string) => void } | null,
): PaletteSource => async (term, signal) => {
  const q = term.trim();
  if (q.length < 2) return [];
  const found = await apiFetch<SearchResults>(`/api/search?q=${encodeURIComponent(q)}`, { signal }).catch((error: unknown) => {
    // A term typed into Ctrl K: said (else it reads as "nothing found"), once, rewritten in place as the typing goes on.
    if (!signal?.aborted) toastError("Could not search the pages", error, { id: "lib-palette-search" });
    return null;
  });
  if (!found) return [];
  if (found.total === 0) {
    // Nothing found: the words typed, offered as a page to write (owner's soft-launch checks: a search that found
    // nothing left Ctrl K at "Nothing matches", with no way on).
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
      // Found by the server, so it answers to the term whether or not its title does.
      search: [term],
      ...(open && listed(h.id) ? { run: () => open(`/p/${h.id}`) } : { href: `/p/${h.id}` }),
    })),
    // The way to every match comes after the matches: its own words do not hold the term, or the palette would rank it
    // over each page found by its text (it scores a label over the words a row answers to).
    { id: "found:all", group: FOUND, label: found.total > 1 ? `See all ${found.total} pages that match` : "Open this search on the Search page", hint: "With what matched, and filters", icon: <SearchIcon />, search: [term], href: all, uncounted: true },
  ];
};

/**
 * Ask from Ctrl K, wherever the person is (owner: Ask opened from two screens only): what they typed,
 * asked of the pages they can open, in the drawer. Offered once the words could be a question (two words or more),
 * under the pages that match, and named Library's so it is never taken for the suite's own agent.
 */
export const askSourceFor = (ask: (question: string) => void): PaletteSource => async (term) => {
  const q = term.trim();
  if (q.split(/\s+/).length < 2) return [];
  return [{ id: "ask:typed", group: ASK, label: `Ask Vulpes: “${q}”`, hint: "An answer from your pages, with its sources", icon: <AskIcon />, search: [term], run: () => ask(q) }];
};

/**
 * Brings a section into view as its heading opens it, the focus on its first row. The headings stay in sight as the
 * rail scrolls, under its fixed rows, the last one pinned to the rail's foot while its section is below (globals.css),
 * so an open space's long tree never hides the sections after it.
 */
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

/** The last section's capped group draws its rows straight into the scroller (space-types.css), its All row last. */
const PINNED_ALL = ".lib-things[data-pin-all]:not([hidden]) > [data-rail-rows] > .fx-rail-link:last-child";

/** Where a section's body is drawn: a capped group's body steps aside for its rows (display: contents), so it is measured by them. */
function boxOf(el: Element): DOMRect {
  if (getComputedStyle(el).display !== "contents") return el.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(el);
  return range.getBoundingClientRect();
}

/**
 * Brings the current row of a capped group (the space on screen) into the rail's view when it opens on it, a third of
 * the way down what shows under the fixed rows, as PageTree does a page's row; the All row is in sight already where it
 * is pinned. In the icon column (`column`) it starts from the top, so a scroll the open rail made is not left behind
 * there. It waits two frames, as the rail does before it puts back a stored collapse, so it measures the rail that stays.
 */
function CurrentInView({ scope, pathname, current = null, column = false }: { scope: string; pathname: string; /** The space on screen, which can be known a fetch after the address. */ current?: string | null; column?: boolean }) {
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
 * Marks a section heading pinned over its list as the rail scrolls (`data-stuck`: "top" with rows
 * passing under it, "bottom" with its section still below), so globals.css can soften the edge rows
 * meet it at instead of slicing them, and tells the headings how far down the pinned fixed rows reach
 * (`--lib-rail-pin`), the line they stick at. The last section's capped group keeps its All row in sight at the
 * rail's foot (round 3, "All clients" was under the account block): that row is marked stuck while its group is below,
 * and the heading waiting at the foot sits above it (`--lib-rail-all`, its height). Before paint, and before PageTree
 * scrolls the row on screen into view under them. A row the keyboard reaches under what is pinned comes out from under it.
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
      // Headings and bodies in the order they are drawn, across the sections: the body before a heading is the one above it.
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

/**
 * A section's heading: the type's plural, folding its section (owner: every space is reached from Ctrl+K too,
 * so a long section can fold away), remembered in this browser; a section opens again whenever the page on screen is
 * in it. Opening one brings it into view, the focus on its first row.
 */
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
const FIXED_KEYS: Record<string, string> = { "/": "h", "/inbox": "i", "/graph": "r", "/rooms": "o", "/settings": "s", "/shared": "w" };

/** An organisation's space type, as the rail and the palette name and group its spaces. */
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
  /** When it was made (ISO): the team spaces take their g letters in this order. */
  createdAt?: string;
}

/**
 * Library's own keys, beside the suite's (the sheet and Help both draw them). A chord is one cap: Help reads
 * the caps of a row as alternatives ("↑ or ↓"), so three caps for one chord would say "Ctrl or Shift or ↑".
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

/** A capped type's group of things over the spaces given (`thingsGroup`), each a space's face or look. */
function groupOf(section: RailSection<ShellType, ShellSpace>, spaces: readonly ShellSpace[], order: { pinned: string[]; recent: string[]; current: string | null; pathname: string; allHref?: string }) {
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
    allHref: order.allHref ?? `/spaces/${type.key}`,
    allActive: order.pathname === `/spaces/${type.key}`,
  });
}

/** The All row's link while the rail's filter narrows a group: its collection page, narrowed the same way. */
function allHrefOf(key: string, filter: SpaceFilterState): string | undefined {
  if (!filter.open) return undefined;
  const q = new URLSearchParams();
  if (filter.text.trim()) q.set("q", filter.text.trim());
  if (filter.access !== "all") q.set("access", filter.access);
  const query = q.toString();
  return `/spaces/${key}${query ? `?${query}` : ""}`;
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
  recents = [],
  rooms = [],
  ask = false,
  aiOff = false,
  children,
}: {
  user: { email: string; name: string; role: string; roleLabel: string };
  /** The person's name, photo and profile link as Foxden Admin holds them (`accountFace`), for the rail's account block. */
  face?: AccountFace;
  /** The organisation's space types, in their sidebar order. */
  types: ShellType[];
  spaces: ShellSpace[];
  /** The spaces this person pinned (ids), in the order they pinned them. */
  pinned?: string[];
  /** The spaces this person used lately (ids), most recent first. */
  recent?: string[];
  /** The space the screen is in and its tree, when its section draws one: the only pages the screen carries. */
  tree: ScreenTree;
  bugReports: boolean;
  /** How many things wait for this person to accept or turn down: the number on the rail's Inbox. */
  waiting?: number;
  /** How many pages colleagues have shared with this person (§8.4): the rail's "Shared with me" row always shows, with this count when some are. */
  sharedWithMe?: number;
  /** The pages this person opened last, for the palette's idle list. */
  recents?: ReadonlyArray<{ id: string; title: string; spaceName: string }>;
  /** The rooms this person may open (§11), so ⌘K reaches one in a step; none while rooms are off. */
  rooms?: Array<{ id: string; name: string; space: string }>;
  /** Whether Ask is offered here (AI is not off and the organisation's switch is on): Ctrl K asks from any screen. */
  ask?: boolean;
  /** Admin's gateway would not serve AI now (no key): Ctrl K leaves out the pages that only make sense with AI. */
  aiOff?: boolean;
  /** The page, under the top bar. */
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [helpOpen, setHelpOpen] = useState(false);
  // Ask, from any screen: the drawer and its conversation live here, so closing it loses nothing. A question typed
  // into Ctrl K starts a new conversation and is asked as the drawer opens.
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
    { href: "/", label: "Home", icon: <HomeIcon />, active: pathname === "/" || pathname === "/changes" },
    // A fixed destination of its own, not only the bell's "See everything" (the bell still says what is new).
    { href: "/inbox", label: "Inbox", icon: <BellIcon />, active: isPathActive(pathname, "/inbox"), ...(waiting > 0 ? { badge: waiting > 99 ? "99+" : String(waiting) } : {}) },
    { href: "/graph", label: "Graph", icon: <GraphIcon />, active: isPathActive(pathname, "/graph") },
    { href: "/settings", label: "Settings", icon: <SettingsIcon />, active: isPathActive(pathname, "/settings") },
  ];
  rows.splice(-1, 0, ...roomsRows(pathname));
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
  // Every space of a type that shows them all is a destination (its g letter, if its type gives one); a capped type's
  // are the palette's, under the type's plural.
  const spaceRows = sections
    .filter((x) => !x.capped)
    .flatMap((x) => x.spaces.map((s) => ({ href: `/s/${s.slug}`, label: s.name, icon: <SpaceMark mark={s.mark} name={s.name} slug={s.slug} size="rail" />, search: ["space", ...(x.type ? [x.type.singular] : [])], key: (x.letters && letterOf.get(`/s/${s.slug}`)) || (false as const) })));

  // The trees the rail holds: the screen's, and each one fetched as a space opened or a page was reached in it.
  const rail = useRailTrees(tree, pathname);
  // The space the screen is in: a space's own screen, or the page's.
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

  // Each capped type's every space (the rail's cap aside) under its plural: Ctrl+K reaches a row the cap hides (G9).
  const cappedGroups = useMemo(
    () => sections.filter((x) => x.capped).map((x) => ({ type: x.type!, group: groupOf(x, x.spaces, { pinned: pinnedHrefs, recent: recentHrefs, current, pathname }) })),
    [sections, pinnedHrefs.join(), recentHrefs.join(), current, pathname], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // The screen's own actions (a page's Share, Export…), registered by components/pages/PageKeys.tsx.
  const screenCommands = useScreenCommands();
  const commands = useMemo<PaletteCommand[]>(() => {
    // A page in any space this person writes in, in one step: made as Untitled, opened with its title ready to type.
    const newIn = (spaceId: string) =>
      void createUntitledPageAction(spaceId, null).then(
        (r) => (r.id ? router.push(`/p/${r.id}?new=1`) : toastError("The page was not made", new Error(r.error ?? "Could not make the page."))),
        (error) => toastError("The page was not made", error),
      );
    return [
      ...screenCommands,
      ...recents.map((p) => ({ id: `page:${p.id}`, group: RECENTLY, label: p.title, hint: p.spaceName, icon: <PageIcon />, href: `/p/${p.id}` })),
      // One New page row: the screen's own where it has one (a space's, or beside the page on screen).
      ...(newPageSpace && !screenCommands.some((c) => c.id === "screen:new") ? [{ id: "create:page", group: CREATE, label: "New page", hint: `In ${newPageSpace.name}`, icon: <PlusIcon />, run: () => newIn(newPageSpace.id) }] : []),
      // A new space from Ctrl K: All spaces, with its New space open ("new space" found only New page).
      { id: "create:space", group: CREATE, label: "New space", hint: "A place for a team's or a client's pages", icon: <PlusIcon />, search: ["create add space team client"], href: "/spaces?new=1" },
      { id: "go:changes", group: "Pages", label: "What changed", hint: "Pages written or edited lately", icon: <PageIcon />, search: ["recent changes edits new activity history"], href: "/changes" },
      ...(ask ? [{ id: "ask:open", group: ASK, label: "Ask Vulpes", hint: "An answer from your company's pages, with its sources", icon: <AskIcon />, search: ["ask question answer ai pages library"], run: () => askOf.current() }] : []),
      ...cappedGroups.flatMap(({ type, group }) =>
        group.destinations.map((d) => ({
          id: `space:${d.href}`,
          group: type.plural,
          label: d.label,
          hint: d.href.startsWith("/spaces/") ? undefined : type.singular,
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
  const typeName = (key: string) => types.find((t) => t.key === key)?.plural ?? null;
  const screen = pathname.startsWith("/p/") ? "Page" : pathname.startsWith("/s/") ? "Space" : pathname.startsWith("/spaces/") ? typeName(pathname.split("/")[2] ?? "") : pathname === "/changes" ? "What changed" : (rows.find((r) => r.active)?.label ?? null);
  // Help (den canon v9, 7.8): what this screen shows, the suite's keys with the rail's g letters, and Library's own.
  // It has no docs site to point at, and no setting that would add one, so Help draws no docs line at all
  // (`docs: false`): "Whoever runs it can add one" promised a setting there is not.
  // Each space in its own name (G3), and only the keys that work on this screen (the ones it registered).
  const helpSpace = (slug: string) => {
    const s = spaces.find((x) => x.slug === slug);
    return s ? { name: s.name, kind: s.kind, type: types.find((t) => t.key === s.typeKey)?.singular ?? null } : null;
  };
  const about = aboutScreen(pathname, { typeName, space: helpSpace });
  const screenKeys = screenShortcuts(pathname, screenCommands);
  const ownKeys: ShortcutSection[] = [...(screenKeys ? [screenKeys] : []), TREE_KEYS];
  const help = {
    about: about ? <p>{about}</p> : null,
    shortcuts: [everywhere(goToLetters([...fixed, ...spaceRows]), { mac: isMac() }), ...ownKeys],
    docs: false as const,
    open: helpOpen,
    onOpenChange: setHelpOpen,
  };
  const cappedPlurals = cappedGroups.map((g) => g.type.plural);

  // The filter narrows what is drawn in every section, never which letter a space has.
  const drawn = sections.map((x, i) => ({ ...x, shown: filterSpaces(x.spaces, filter), first: i === 0 }));
  const total = drawn.reduce((n, x) => n + x.spaces.length, 0);
  const shownCount = drawn.reduce((n, x) => n + x.shown.length, 0);
  // The first section keeps its heading (it holds the filter and New space); another shows while it has a space to draw.
  const visible = drawn.filter((x) => x.first || x.shown.length > 0);
  // The icon column keeps the spaces (owner): each space of a type that shows them all, as the rail's own rows,
  // with the fill and the marker on the one you are in; a capped type keeps its group, below them (round 3).
  const iconColumn = sections.filter((x) => !x.capped).flatMap((x) => x.spaces).map((s) => ({
    href: `/s/${s.slug}`,
    label: s.name,
    icon: <SpaceMark mark={s.mark} name={s.name} slug={s.slug} size="rail" />,
    active: currentSpace?.id === s.id,
    key: false as const,
  }));
  // The way to every space at once, with the archived and deleted ones a tab away (/spaces): one quiet row under the
  // first section, which stays when that section is folded and in the icon column.
  const allSpaces = { href: "/spaces", label: "All spaces", icon: <Icon name="list" />, active: pathname === "/spaces", key: false as const };
  // Each section is a block among the rail's groups, after its fixed rows and inside the nav that scrolls (space.css
  // pins the fixed rows and lets each block's wrapper step aside, so the headings stay siblings in the scroller: they
  // stick to it, the last to its foot). A capped type's rows are the rail's own (`rows`), under the section's heading.
  const blocks: RailBlock[] = visible.map((x, i) => ({
    id: `section:${x.id}`,
    section: ({ collapsed, rows }) => {
      // Collapsed, the spaces of every type that shows them all come first, then each capped group: its faces, the one you
      // are in among them, and its All row, each with its name on hover.
      if (collapsed)
        return (
          <>
            {x.first && <div className="lib-rail-spaces">{rows({ label: "Spaces", items: [...iconColumn, allSpaces] })}</div>}
            {x.capped && <div className="lib-rail-spaces lib-rail-things">{rows(groupOf(x, x.spaces, { pinned: pinnedHrefs, recent: recentHrefs, current, pathname }).group)}</div>}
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
          {/* The last section's capped group keeps its All row in sight at the rail's foot (data-pin-all, space-types.css). */}
          <div id={`lib-rail-${x.id}`} className={`lib-rail-body${x.capped ? " lib-things" : ""}`} data-pin-all={x.capped && i === visible.length - 1 ? "" : undefined} hidden={!open}>
            {x.capped ? (
              rows(groupOf(x, x.shown, { pinned: pinnedHrefs, recent: recentHrefs, current, pathname, allHref: allHrefOf(x.type!.key, filter) }).group)
            ) : (
              <PageTree
                label={x.label}
                // A space's pages, once fetched, say whether it folds; until then the server's word does.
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
      {/* The first stop for a keyboard (den canon v9, a11y): straight past the rail and the top bar to the page. */}
      <a className="lib-skip" href="#lib-content">
        Skip to the page
      </a>
      {/* The suite's one rail (ProductRail, as every den product wears it): the lockup and switcher, the bell in the
          head and the phone bar, the search over the rows, the g letters, and Report a bug and Help in the foot. What is
          Library's is its pages, its space sections, its bell, its Help and, on a phone, search one tap from the bar. */}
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
          // The face and name lead to the person's one profile: Admin's when connected, and Library's own account
          // page when it runs alone (the rule's "product's own page"). Sign out stays a button beside it.
          profileHref: face?.profileHref ?? "/settings/account",
          profileLabel: face?.profileHref ? undefined : "Your settings",
          role: user.roleLabel,
          signOutAction: "/api/auth/logout",
        }}
        search="Search pages"
        bell={(placement) =>
          placement === "rail" ? (
            <InboxBell placement="rail" waiting={waiting} />
          ) : (
            <>
              {barEnd("phone") && <BackgroundStatus />}
              <button type="button" className="fx-menu-btn" aria-label="Search" onClick={() => openPalette()}>
                <SearchIcon size={20} />
              </button>
              <InboxBell placement="bar" waiting={waiting} />
            </>
          )
        }
        help={help}
        bugReport={bugReports ? { route: screen } : undefined}
      />
      <main className="fx-shell-main">
        {/* The top bar (den canon v9, 4.1), from 900px up: the page's breadcrumbs at its left, the work that outlives
            the click at its right (the bell and Help are the rail's). */}
        <header className="lib-topbar">
          {/* Work that outlives the click (G2): quiet until something runs, such as invitations going out. */}
          {barEnd("desk") && <BackgroundStatus />}
        </header>
        <span id="lib-content" tabIndex={-1} className="lib-content-start" />
        {children}
      </main>
      {ask && <AskDrawer key={asking.n} open={asking.open} onClose={() => setAsking((was) => ({ ...was, open: false }))} question={asking.question} asked={!!asking.question} turns={askTurns} setTurns={setAskTurns} />}
      <SuiteKeys
        destinations={[...fixed, ...spaceRows.map((d) => ({ ...d, active: pathname === d.href }))]}
        commands={commands}
        hidePages={aiOff ? AI_ONLY_PAGES : undefined}
        // Idle, Ctrl+K offers the screen's own actions, what you opened last and New page; each capped type's spaces
        // (under its plural), the rooms, every page and a new page in each space answer once you type.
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
