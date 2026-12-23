"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Fox } from "./Fox";
import { useLocale } from "./locale";
import { goToLetters, isSidebarKey, onToggleSidebar } from "./keys";
import { rove } from "./overlay";
import { PaneHandle } from "./PaneHandle";
import { goTitle } from "./shortcuts";
import { initialsOf } from "../../shared/src/format/index";
import { OWNER_CHIP } from "../../shared/src/access/copy";
import { isGroupOpen, parseFlag, parseList, RAIL_WIDTH, railKeys, toggleIn } from "./rail-state";
import { safeLocal } from "./storage";
import { railCollapsedStore, railWidthStore } from "./suite-rail";
import { useKeydown } from "./use-keydown";

export { isPathActive, pickActive } from "./rail-state";

/**
 * The operator rail behind every den shell; a product passes only what differs. Stored preferences apply after
 * mount and `ready` enables transitions only then, so a collapsed rail does not animate shut on every load.
 * `RailItem`'s `href`/`label` also feed the palette's `g` jumps.
 */

export interface RailItem {
  /** Navigation destination, also used for pin identity and palette entries. */
  href: string;
  /** Visible link name and source for its keyboard destination letter. */
  label: string;
  /** Navigation glyph, retained when the rail collapses. */
  icon: ReactNode;
  /** Marks this destination as the current page. */
  active: boolean;
  /** A quiet count or marker after the label; hidden in the icon column. */
  badge?: ReactNode;
  /**
   * A reading at the far end of the row. Unlike `badge` it stays drawn in the icon column, so a state that must not
   * go unseen (a live call) survives the collapse. The product decides what it says to assistive tech.
   */
  trailing?: ReactNode;
  /** The row's own menu: beside the link rather than in it, shown on hover and focus, and not in the icon column. */
  menu?: ReactNode;
  /** Claims this row's `g` letter; `false` takes none. */
  key?: string | false;
}

export interface RailGroup {
  /** Stable id for a collapsible group's remembered state; defaults to the label. */
  id?: string;
  /** Rendered as a small-caps heading and as the group's accessible name. */
  label?: string;
  /** Navigation destinations in their unpinned display order. */
  items: RailItem[];
  /** The heading folds the group. Needs a `label`. */
  collapsible?: boolean;
  /** A collapsible group that starts folded. */
  defaultClosed?: boolean;
  /** Pin this group's items first inside the group, without moving the navigation. */
  pinWithinGroup?: boolean;
  /** Drawn under the nav, above the foot: it stays in view while the other groups scroll. */
  foot?: boolean;
}

/**
 * A product's own block among the groups, inside the nav that scrolls. Its rows keep their own keys: the nav's
 * arrow keys stand aside inside it.
 */
export interface RailSection {
  /** Stable id, unique among the groups. */
  id: string;
  /** Draws the section; `collapsed` is the icon column, where most sections step aside. */
  section: (state: RailSectionState) => ReactNode;
}

/**
 * The slots' state, and `rows`, which draws a group's rows in the rail's own markup under a heading the product
 * draws. The group's label names them, they take no `g` letter, and arrow keys walk them among themselves.
 */
export type RailSectionState = RailSlotState & {
  /** The group's rows, as the rail draws a group's rows. */
  rows: (group: RailGroup) => ReactNode;
};

const isSection = (group: RailGroup | RailSection): group is RailSection => "section" in group;
const atFoot = (group: RailGroup | RailSection) => !isSection(group) && !!group.foot;

export interface RailProps {
  /** Accessible name for the product navigation. */
  label: string;
  /** Product identity artwork and its home destination. */
  brand: {
    /** Home destination for the product brand link. */
    href: string;
    /** Accessible product name for the brand link. */
    name: string;
    /** Shown expanded; `mark` is shown collapsed. */
    lockup: ReactNode;
    /** The phone bar has a light ground, even when the rail is dark. */
    lockupOnLight?: ReactNode;
    /** Compact brand artwork shown in the collapsed rail. */
    mark: ReactNode;
    /** Mobile brand artwork used when lockupOnLight is absent. */
    topbarMark: ReactNode;
  };
  /** Navigation groups shared by the desktop rail and mobile drawer, in order; a `RailSection` among them is the product's own block. */
  groups: (RailGroup | RailSection)[];
  /** Optional: a product with its own account control puts it in `footerExtra`. */
  account?: {
    /** Account address, used as the default name and tooltip. */
    email: string;
    /** Shown instead of the address when set; the address stays its tooltip. */
    name?: string | null;
    /** Role text beneath the account name. */
    role: string;
    /** The suite's Owner (`AccountFace.owner`): the block reads "Owner" instead of `role`, as `accountChip` does. */
    owner?: boolean;
    /** Form destination or server action used to end the session. */
    signOutAction: string | ((formData: FormData) => void | Promise<void>);
    /** Sign-out button text; defaults to Sign out. */
    signOutLabel?: string;
    /** Icon controls drawn beside sign-out (the appearance menu), so a product needs no row of its own for them. */
    controls?: ReactNode;
    /** The person's photo. A missing or failed image keeps the initials. */
    image?: string | null;
    /**
     * Where the face and name lead: Admin's `/profile` when connected, the product's own page alone. Absent, the block
     * is not a link.
     */
    profileHref?: string | null;
    /** The link's label for a screen reader and a tooltip; defaults to "Your profile". */
    profileLabel?: string;
  };
  /** Per product, so two products on one origin do not share a setting. */
  storageKey: string;
  /** Allows destinations to be pinned; defaults to false. */
  pinnable?: boolean;
  /** Additional content beside the desktop rail brand. */
  headExtra?: ReactNode;
  /** The suite switcher, drawn right after the logo in the rail and drawer heads: `<AppSwitcher variant="chevron" />`. */
  switcher?: ReactNode;
  /**
   * The whole logo area as the suite switcher's trigger: given the brand (lockup, and the mark the collapsed rail
   * cross-fades to) and the product's home, it returns the switcher wrapping them. Replaces `switcher` and the
   * logo's own home link, so the home address rides into the panel as its first row.
   */
  switcherLockup?: (brand: ReactNode, home: { href: string; name: string }) => ReactNode;
  /** Additional controls in the mobile top bar. */
  topbarExtra?: ReactNode;
  /** Handed `collapsed`: at 72px most content should step aside rather than clip. */
  beforeNav?: (state: RailSlotState) => ReactNode;
  /** Takes the rail's free height and scrolls (Arctic's meeting list). Pass no `groups` to give it the column. */
  afterNav?: (state: RailSlotState) => ReactNode;
  /** A row above the account block (the bug-report button), in rail and drawer alike. */
  footerExtra?: (state: RailSlotState) => ReactNode;
  /** The drag bounds and first width, in px; the suite's `RAIL_WIDTH` unless a
   *  product draws at another density (Fennec, at 90%). */
  width?: {
    /** Minimum expanded rail width in CSS pixels. */
    min: number;
    /** Maximum expanded rail width in CSS pixels. */
    max: number;
    /** Initial and reset rail width in CSS pixels. */
    initial: number
  };
  /**
   * Draw each row's `g` letter after its label (den canon v9, 4.2), from
   * `goToLetters` over the rail's rows in order: the letters `SuiteKeys`
   * computes from the same list. The row's tooltip says the whole chord
   * ("Home (G then H)"); under v9 the letter shows only while `g` has armed
   * "go to" (`data-fx-go`, which `SuiteKeys` sets). Off by default, so a rail
   * that does not ask renders exactly as before.
   */
  goKeys?: boolean;
  /**
   * A nav longer than its window fades its rows at an edge with more past it, as deep as what is past (up to a row),
   * so it says it scrolls before anyone tries, and the current row arrives clear of the fade. Off by default: a rail
   * whose own block pins rows at its edges (Library's headings) keeps its own edges.
   */
  fadeEdges?: boolean;
  /**
   * The page is an editor (a composer, a builder, a canvas): the rail starts as the icon column so the work has the
   * window, whatever the person keeps on other pages. A person's toggle here is remembered for editors alone, under
   * this product's own key, and never changes the suite's shared collapse; off an editor the rail is as they left it.
   */
  fold?: boolean;
  /** Content fragment, for example "#main". Import css/kit.css for its focus look. */
  skipTo?: string;
  /**
   * A small fox that lives out of sight behind the account block and comes
   * up once a session, for the first success (`celebrate()`, which every
   * success toast calls), to backflip and duck back down. Decorative and
   * pointer-transparent; needs `account`. Off by default, so a rail that does
   * not ask renders exactly as before.
   */
  fox?: boolean;
}

/** `closeDrawer` is for a slot whose rows are not links: a navigation closes the drawer on its own. */
export type RailSlotState = {
  /** Whether the desktop rail is showing its compact icon column. */
  collapsed: boolean;
  /** Closes the mobile drawer after a slot action that does not navigate. */
  closeDrawer: () => void
};

const DESKTOP = "(min-width: 900px)";

const IconSidebar = (
  <svg data-ico="sidebar" viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <path d="M9 3v18" />
  </svg>
);
const IconFold = (
  <svg data-ico="fold" viewBox="0 0 24 24" width={14} height={14} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="m6 9 6 6 6-6" />
  </svg>
);
const IconPin = (
  <svg data-ico="pin" viewBox="0 0 24 24" width={14} height={14} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M12 17v5" />
    <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
  </svg>
);
const IconMenu = (
  <svg data-ico="menu" viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M3 6h18M3 12h18M3 18h18" />
  </svg>
);
const IconClose = (
  <svg data-ico="close" viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);
const IconSignOut = (
  <svg data-ico="signout" viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    <path d="m16 17 5-5-5-5" />
    <path d="M21 12H9" />
  </svg>
);

const ROWS = ".fx-rail-link, .fx-rail-group-toggle";

function onNavKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  // A section keeps its own keys, and the walk passes it by; rows the rail drew inside one (`rows`) walk among themselves.
  const drawn = (event.target as HTMLElement).closest?.<HTMLElement>("[data-rail-rows]") ?? null;
  if (!drawn && (event.target as HTMLElement).closest?.("[data-rail-section]")) return;
  const rows = [...(drawn ?? event.currentTarget).querySelectorAll<HTMLElement>(ROWS)].filter((el) => el.offsetParent !== null && (drawn !== null || !el.closest("[data-rail-section]")));
  const next = rove(event.key, rows.length, rows.indexOf(document.activeElement as HTMLElement), false);
  if (next === null) return;
  event.preventDefault();
  rows[next]!.focus();
}

/** Persistent operator navigation with collapse, resize, groups, pins, account controls and a mobile drawer. */
export function Rail({
  label,
  brand,
  groups,
  account,
  storageKey,
  pinnable = false,
  headExtra,
  switcher,
  switcherLockup,
  topbarExtra,
  beforeNav,
  afterNav,
  footerExtra,
  width = RAIL_WIDTH,
  goKeys = false,
  fadeEdges = false,
  fold = false,
  skipTo,
  fox = false,
}: RailProps) {
  const pathname = usePathname();
  const { rail: m, palette: words } = useLocale().messages;
  const keys = railKeys(storageKey);
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [closed, setClosed] = useState<string[]>([]);
  const [pinned, setPinned] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const railRef = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;

  // An editor keeps its own fold (`fold`): folded until the person opens it there, apart from the suite's value.
  const foldKey = `${keys.collapsed}-editor`;
  const storedCollapse = useCallback(
    () => (fold ? safeLocal.get(foldKey) !== "0" : parseFlag(railCollapsedStore.get(keys.collapsed))),
    [fold, foldKey, keys.collapsed],
  );
  useEffect(() => {
    setCollapsed(storedCollapse());
    setClosed(parseList(safeLocal.get(keys.closed)));
    setPinned(parseList(safeLocal.get(keys.pinned)));
    // Two frames, so the restored width lands before transitions come on.
    const id = requestAnimationFrame(() => requestAnimationFrame(() => setReady(true)));
    // Collapsed in another product while this tab was in the background: follow it on return.
    const back = () => document.visibilityState === "visible" && setCollapsed(storedCollapse());
    document.addEventListener("visibilitychange", back);
    return () => {
      cancelAnimationFrame(id);
      document.removeEventListener("visibilitychange", back);
    };
  }, [storedCollapse, keys.closed, keys.pinned]);

  const toggleCollapsed = useCallback(
    () =>
      setCollapsed((c) => {
        if (fold) safeLocal.set(foldKey, c ? "0" : "1");
        else railCollapsedStore.set(keys.collapsed, c ? "0" : "1");
        return !c;
      }),
    [fold, foldKey, keys.collapsed],
  );
  const toggleGroup = (id: string) =>
    setClosed((list) => {
      const next = toggleIn(list, id);
      safeLocal.set(keys.closed, JSON.stringify(next));
      return next;
    });
  const togglePin = (href: string) =>
    setPinned((list) => {
      const next = toggleIn(list, href);
      safeLocal.set(keys.pinned, JSON.stringify(next));
      return next;
    });

  const toggle = useCallback(() => {
    if (window.matchMedia(DESKTOP).matches) toggleCollapsed();
    else setOpen((o) => !o);
  }, [toggleCollapsed]);

  useKeydown((event) => {
    if (isSidebarKey(event)) {
      event.preventDefault();
      toggle();
    } else if (event.key === "Escape" && open) {
      setOpen(false);
    }
  });
  useEffect(() => onToggleSidebar(toggle), [toggle]);

  useEffect(() => setOpen(false), [pathname]);

  // The pressed row lights at once; the page arriving settles it, and a press that leads nowhere gives the mark
  // back.
  const [pressed, setPressed] = useState<string | null>(null);
  useEffect(() => setPressed(null), [pathname]);
  useEffect(() => {
    if (pressed === null) return;
    const gaveUp = setTimeout(() => setPressed(null), 8000);
    return () => clearTimeout(gaveUp);
  }, [pressed]);

  // The current page never scrolls out of the rail. On arrival the nav, and only the nav, brings it into view, clear
  // of the `fadeEdges` fade (shell.css, 40px), and in the phone's drawer too, which is laid out off-screen while
  // shut.
  useEffect(() => {
    for (const holder of fadeEdges ? [railRef.current, drawerRef.current] : [railRef.current]) {
      const nav = holder?.querySelector<HTMLElement>(".fx-rail-nav");
      const current = nav?.querySelector<HTMLElement>('[aria-current="page"]');
      if (!nav || !current) continue;
      const box = nav.getBoundingClientRect();
      const row = current.getBoundingClientRect();
      // Clear of the fade's edge, or 12px past the nav's own edge.
      const [room, past] = fadeEdges ? [48, 0] : [0, 12];
      if (row.top < box.top + room) nav.scrollTop -= box.top + room - row.top + past;
      else if (row.bottom > box.bottom - room) nav.scrollTop += row.bottom - (box.bottom - room) + past;
    }
  }, [pathname, fadeEdges]);

  // Left open across a resize to desktop, the drawer's scrim would cover the page.
  useEffect(() => {
    const mql = window.matchMedia(DESKTOP);
    const onChange = () => mql.matches && setOpen(false);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) closeRef.current?.focus();
    else if (wasOpen.current && !window.matchMedia(DESKTOP).matches) menuRef.current?.focus();
    wasOpen.current = open;
  }, [open]);

  // The open drawer is modal: everything beside it, up to <body>, is inert, so Tab cannot walk out onto the page
  // beneath. The scrim stays live, so a tap beside it still closes it. Only what this effect made inert is given
  // back.
  useEffect(() => {
    const drawer = drawerRef.current;
    if (!open || !drawer) return;
    const made: Element[] = [];
    for (let node: Element = drawer; node.parentElement && node !== document.body; node = node.parentElement)
      for (const sibling of node.parentElement.children)
        if (sibling !== node && !sibling.classList.contains("fx-scrim") && !sibling.hasAttribute("inert") && !(sibling instanceof HTMLScriptElement)) {
          sibling.setAttribute("inert", "");
          made.push(sibling);
        }
    return () => made.forEach((element) => element.removeAttribute("inert"));
  }, [open]);

  // Escape and [ close the drawer (the window listener stands down while a modal is open), and Tab wraps. A key
  // meant for a dialog or popover opened from the drawer is that overlay's.
  const onDrawerKey = (event: ReactKeyboardEvent<HTMLElement>) => {
    const drawer = drawerRef.current;
    if (!open || !drawer || event.defaultPrevented) return;
    if ((event.target as Element).closest("dialog, [popover], [role='dialog']") !== drawer) return;
    if (event.key === "Escape" || isSidebarKey(event.nativeEvent)) {
      event.preventDefault();
      setOpen(false);
    } else if (event.key === "Tab") {
      const stops = [...drawer.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [tabindex]")].filter(
        (el) => el.tabIndex >= 0 && !el.matches(":disabled") && !el.closest("[inert]") && el.checkVisibility?.() !== false,
      );
      const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
      if (stops.length && document.activeElement === edge) {
        event.preventDefault();
        (event.shiftKey ? stops[stops.length - 1] : stops[0])!.focus();
      }
    }
  };

  // A pin whose destination has gone (role change, module off) is simply not drawn.
  const orderedGroups = groups.map((g) => isSection(g) ? g : g.pinWithinGroup ? {
    ...g,
    items: [
      ...pinned.map((href) => g.items.find((i) => i.href === href)).filter((i): i is RailItem => !!i),
      ...g.items.filter((i) => !pinned.includes(i.href)),
    ],
  } : g);
  const rowsOf = (list: readonly (RailGroup | RailSection)[]) => list.flatMap((g) => (isSection(g) ? [] : g.items));
  const all = rowsOf(orderedGroups.filter((g) => !isSection(g) && !g.pinWithinGroup));
  const pinnedItems = pinnable
    ? pinned.map((href) => all.find((i) => i.href === href)).filter((i): i is RailItem => !!i)
    : [];
  const shown: (RailGroup | RailSection)[] = pinnedItems.length
    ? [
        { id: "pinned", label: m.pinned, items: pinnedItems },
        ...orderedGroups.map((g) => isSection(g) || g.pinWithinGroup ? g : ({ ...g, items: g.items.filter((i) => !pinned.includes(i.href)) })),
      ].filter((g) => isSection(g) || g.items.length > 0)
    : orderedGroups;

  const letterOf = goKeys
    ? new Map([...goToLetters(rowsOf(groups))].map(([letter, item]) => [item.href, letter]))
    : null;

  const row = (item: RailItem, group: RailGroup) => {
    const letter = letterOf?.get(item.href);
    const lit = pressed === null ? item.active : item.href === pressed;
    const link = (
      <Link
        key={item.href}
        href={item.href}
        aria-current={item.active ? "page" : undefined}
        className={`fx-rail-link${lit ? " fx-rail-link-active" : ""}`}
        onClick={(event) => {
          if (!item.active && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) setPressed(item.href);
        }}
        title={letter ? goTitle(item.label, letter, words) : collapsed ? item.label : undefined}
        {...(letter ? { "aria-keyshortcuts": `g ${letter}` } : {})}
      >
        <span className="fx-rail-icon">{item.icon}</span>
        <span className="fx-rail-label">{item.label}</span>
        {item.badge !== undefined && item.badge !== null && (
          <span className="fx-rail-badge">{item.badge}</span>
        )}
        {letter && (
          <kbd className="fx-rail-key" aria-hidden="true">
            {letter.toUpperCase()}
          </kbd>
        )}
        {item.trailing != null && <span className="fx-rail-trailing">{item.trailing}</span>}
      </Link>
    );
    const menu = item.menu != null ? <span className={`fx-rail-menu${pinnable || group.pinWithinGroup ? " fx-rail-menu-pinned" : ""}`}>{item.menu}</span> : null;
    if (!pinnable && !group.pinWithinGroup) return menu ? <div key={item.href} className="fx-rail-row fx-rail-row-menu">{link}{menu}</div> : link;
    const isPinned = pinned.includes(item.href);
    const pinTarget = group.pinWithinGroup ? m.pinTopOf(group.label ?? m.thisGroup) : m.pinTop;
    return (
      <div key={item.href} className={`fx-rail-row${menu ? " fx-rail-row-menu" : ""}`}>
        {link}
        {menu}
        <button
          type="button"
          className="fx-rail-pin"
          aria-pressed={isPinned}
          aria-label={isPinned ? m.unpin(item.label) : m.pin(item.label, pinTarget)}
          title={isPinned ? m.unpinTitle : m.pinTitle(pinTarget)}
          tabIndex={collapsed ? -1 : undefined}
          onClick={() => togglePin(item.href)}
        >
          {IconPin}
        </button>
      </div>
    );
  };

  const slot = (folded: boolean): RailSlotState => ({ collapsed: folded, closeDrawer: () => setOpen(false) });
  const nav = (idPrefix: string, state: RailSlotState) => (
    // Unlabelled: the <aside> carries the name; labelling both reads it twice.
    <>
      <nav className={fadeEdges ? "fx-rail-nav fx-rail-nav-fades" : "fx-rail-nav"} onKeyDown={onNavKeyDown}>
        {shown.filter((group) => !atFoot(group)).map(draw(idPrefix, state))}
      </nav>
      {shown.some(atFoot) && (
        <nav className="fx-rail-nav fx-rail-nav-foot" onKeyDown={onNavKeyDown}>
          {shown.filter(atFoot).map(draw(idPrefix, state))}
        </nav>
      )}
    </>
  );
  const draw = (idPrefix: string, state: RailSlotState) => (group: RailGroup | RailSection) => {
    if (isSection(group))
      return (
        <div key={group.id} className="fx-rail-group" data-rail-section="">
          {group.section({
            ...state,
            rows: (drawn) => (
              <div role="group" aria-label={drawn.label} data-rail-rows="">
                {drawn.items.map((item) => row(item, drawn))}
              </div>
            ),
          })}
        </div>
      );
    const id = group.id ?? group.label ?? String(shown.indexOf(group));
    const foldable = !!group.collapsible && !!group.label;
    const isOpen = !foldable || isGroupOpen(closed, id, { collapsed, defaultClosed: group.defaultClosed });
    const bodyId = `${idPrefix}-group-${id.replace(/\W+/g, "-")}`;
    return (
      // The group's aria-label is announced; the visible label is aria-hidden.
      <div key={id} className="fx-rail-group" role={group.label ? "group" : undefined} aria-label={group.label}>
        {foldable ? (
          <button
            type="button"
            className="fx-rail-group-label fx-rail-group-toggle"
            aria-expanded={isOpen}
            aria-controls={bodyId}
            tabIndex={collapsed ? -1 : undefined}
            onClick={() => toggleGroup(id)}
          >
            <span>{group.label}</span>
            {!isOpen && group.items.some((item) => item.active) && (
              <span className="fx-rail-group-dot" title={m.currentInside} />
            )}
            <span className="fx-rail-group-chevron">{IconFold}</span>
          </button>
        ) : (
          group.label && (
            <div className="fx-rail-group-label" aria-hidden="true">
              {group.label}
            </div>
          )
        )}
        <div id={bodyId} hidden={!isOpen}>
          {group.items.map((item) => row(item, group))}
        </div>
      </div>
    );
  };

  const signOutLabel = account?.signOutLabel ?? m.signOut;
  // The drawer is never the icon column, even while the rail behind it is. The fox lives in the expanded rail's
  // block only.
  const accountBlock = (folded: boolean, perch = false) => (
    <>
      {footerExtra && <div className="fx-rail-foot">{footerExtra(slot(folded))}</div>}
      {account && <div className="fx-rail-account" style={fox && perch ? { position: "relative" } : undefined}>
        {fox && perch && !folded && (
          // Clipped at the block's top edge, so it rises from behind it. Set in from the right, so its flip covers neither a
          // row's label nor its g key.
          <span aria-hidden style={{ position: "absolute", right: 40, bottom: "100%", clipPath: "inset(-48px -24px 0 -24px)", pointerEvents: "none" }}>
            <Fox moment="success" behind celebrates="once" size={28} />
          </span>
        )}
        <AccountFace account={account} />
        {account.controls}
        <form
          {...(typeof account.signOutAction === "string"
            ? { method: "post", action: account.signOutAction }
            : { action: account.signOutAction })}
        >
          <button type="submit" className="fx-rail-icon-btn" aria-label={signOutLabel} title={signOutLabel}>
            {IconSignOut}
          </button>
        </form>
      </div>}
    </>
  );

  const railBrandArt = (
    <>
      {/* Both marks stay mounted and cross-fade: swapping would make the rail jump. */}
      <span className="fx-rail-brand-lockup">{brand.lockup}</span>
      <span className="fx-rail-brand-mark" aria-hidden>
        {brand.mark}
      </span>
    </>
  );
  const railBrand = (
    <Link href={brand.href} className="fx-rail-brand" aria-label={brand.name}>
      {railBrandArt}
    </Link>
  );

  return (
    <>
      {skipTo && (
        <a
          className="fx-skip-link"
          href={skipTo}
          onClick={(event) => {
            const target = document.getElementById(skipTo.replace(/^#/, ""));
            if (target) {
              event.preventDefault();
              target.focus();
              target.scrollIntoView({ block: "start" });
            }
          }}
        >
          {m.skipToContent}
        </a>
      )}
      <aside
        ref={railRef}
        className={`fx-rail${collapsed ? " fx-rail-collapsed" : ""}${ready ? " fx-rail-ready" : ""}`}
        aria-label={label}
        data-icon-motion
      >
        <div className="fx-rail-head">
          {/* With a switcher the logo and its chevron share one row; without one the head is unchanged. */}
          {switcherLockup ? (
            <div className="fx-rail-brandrow">{switcherLockup(railBrandArt, { href: brand.href, name: brand.name })}</div>
          ) : switcher ? (
            <div className="fx-rail-brandrow">
              {railBrand}
              {switcher}
            </div>
          ) : (
            railBrand
          )}
          <button
            type="button"
            className="fx-rail-icon-btn fx-rail-collapse-btn"
            onClick={toggleCollapsed}
            aria-label={collapsed ? m.expand : m.collapse}
            aria-expanded={!collapsed}
            title={m.withKey(collapsed ? m.expand : m.collapse, "[")}
          >
            {IconSidebar}
          </button>
        </div>
        {/* The collapse control sits in the logo's row, so the row under it is the search and the bell alone. */}
        <div className="fx-rail-tools">
          {beforeNav && <div className="fx-rail-before">{beforeNav(slot(collapsed))}</div>}
          {headExtra}
        </div>
        {nav("rail", slot(collapsed))}
        {afterNav && <div className="fx-rail-after">{afterNav(slot(collapsed))}</div>}
        {accountBlock(collapsed, true)}
        <PaneHandle
          className="fx-rail-resize"
          variable="--fx-rail-w"
          storageKey={keys.width}
          store={railWidthStore}
          min={width.min}
          max={width.max}
          initial={width.initial}
          label={m.resize}
          target={() => railRef.current}
          collapse={{ isCollapsed: () => collapsedRef.current, toggle: toggleCollapsed }}
        />
      </aside>

      <header className="fx-topbar" data-icon-motion>
        <Link href={brand.href} className="fx-rail-brand" aria-label={brand.name}>
          {brand.lockupOnLight ?? brand.topbarMark}
        </Link>
        <div className="fx-topbar-actions">
          {topbarExtra}
          <button
            ref={menuRef}
            type="button"
            className="fx-menu-btn"
            aria-label={m.openNavigation}
            aria-expanded={open}
            onClick={() => setOpen(true)}
          >
            {IconMenu}
          </button>
        </div>
      </header>

      <div className={`fx-scrim${open ? " fx-scrim-open" : ""}`} onClick={() => setOpen(false)} aria-hidden />

      {/* `inert`, not `aria-hidden`: the closed drawer is only translated off-screen, which leaves it in the tab order. */}
      <aside
        ref={drawerRef}
        className={`fx-drawer${open ? " fx-drawer-open" : ""}`}
        inert={!open}
        role={open ? "dialog" : undefined}
        aria-modal={open || undefined}
        aria-label={label}
        data-icon-motion
        onKeyDown={onDrawerKey}
      >
        <div className="fx-drawer-head">
          {switcherLockup ? (
            <div className="fx-rail-brandrow">{switcherLockup(brand.lockup, { href: brand.href, name: brand.name })}</div>
          ) : switcher ? (
            <div className="fx-rail-brandrow">
              {brand.lockup}
              {switcher}
            </div>
          ) : (
            brand.lockup
          )}
          <button ref={closeRef} type="button" className="fx-menu-btn" aria-label={m.closeNavigation} onClick={() => setOpen(false)}>
            {IconClose}
          </button>
        </div>
        {beforeNav && <div className="fx-rail-before">{beforeNav(slot(false))}</div>}
        {nav("drawer", slot(false))}
        {afterNav && <div className="fx-rail-after">{afterNav(slot(false))}</div>}
        {accountBlock(false)}
      </aside>
    </>
  );
}

/** One link to the person's profile. The photo sits over the initials and is dropped if it fails to load. */
function AccountFace({ account }: { account: NonNullable<RailProps["account"]> }) {
  const [failed, setFailed] = useState<string | null>(null);
  const image = account.image && account.image !== failed ? account.image : null;
  const at = account.email.indexOf("@");
  const face = (
    <>
      <div className="fx-rail-avatar" aria-hidden>
        {initialsOf(account.name?.trim() || account.email)}
        {image && (
          // eslint-disable-next-line @next/next/no-img-element -- a remote photo of any size; no loader to configure
          <img className="fx-rail-avatar-img" src={image} alt="" referrerPolicy="no-referrer" onError={() => setFailed(image)} />
        )}
      </div>
      <div className="fx-rail-account-text">
        <div className="fx-rail-account-name" title={account.email}>
          {/* An address with no name breaks after its @ first, not one letter from its end. */}
          {(account.name !== account.email && account.name) || (at < 0 ? account.email : <>{account.email.slice(0, at + 1)}<wbr />{account.email.slice(at + 1)}</>)}
        </div>
        {(account.owner || account.role) && <div className="fx-rail-account-role">{account.owner ? OWNER_CHIP : account.role}</div>}
      </div>
    </>
  );
  if (!account.profileHref) return face;
  const label = account.profileLabel ?? "Your profile";
  // Named by what it shows, the name and the role: leaving the role out fails label in name (WCAG 2.5.3).
  return (
    <a className="fx-rail-account-link" href={account.profileHref} title={`${label}: ${account.name || account.email}`}>
      {face}
    </a>
  );
}
