"use client";

import { Children, createContext, isValidElement, useContext, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { cx } from "./cx";
import { readingDirection, useLocale } from "./locale";
import { safeSession } from "./storage";
import { bindAccordion, tabHref, tabIds, tabKey, tabValue, type TabActivation } from "./tabs-state";
import { focusAnchor, observeAnchors } from "./anchor-spy";
import type { ControlSize } from "./vocabulary";

/** Line tabs for a record, pills for a panel. Supply only links or only in-place
 * items. TabPanel children stay mounted, preserving edits when changing tabs.
 * baseHref supplies the current URL during SSR; replace changes same-page
 * history in place. Routers may own navigation through onNavigate. */
export interface TabItem {
  /** Unique value identifying the tab and its associated panel. */
  value: string;
  /** Visible tab name. */
  label: ReactNode;
  /** Decorative icon before the tab name. */
  icon?: ReactNode;
  /** Count displayed beside the name, in the LocaleProvider's number format (en-GB without one). */
  count?: number;
  /** Navigation destination; either every item has a link or none do. */
  href?: string;
  /** Prevents selection or navigation and removes the tab from keyboard movement. */
  disabled?: boolean;
  /** Native tooltip, for saying why a disabled tab is. */
  title?: string;
  /** Product-owned actions such as renaming saved views. */
  onDoubleClick?: ComponentProps<"button">["onDoubleClick"];
}
export interface TabsProps extends Omit<ComponentProps<"div">, "defaultValue" | "onChange"> {
  /** Accessible name of the tab list or navigation region. */
  label: string;
  /** Controlled selected tab value; `null` when none of the tabs is current (a builder's inspector showing a field, not one of its sections). */
  value?: string | null;
  /** Initial uncontrolled selection; otherwise selects the first enabled item. */
  defaultValue?: string;
  /** Reports a newly selected tab value. */
  onValueChange?: (value: string) => void;
  /** Line treatment for pages or pills for panels; defaults to line. */
  variant?: "line" | "pills";
  /** Tab size register; defaults to default. */
  size?: ControlSize;
  /** Whether arrow-key focus selects immediately or waits for activation; defaults to auto. */
  activation?: TabActivation;
  /** Tab definitions in display order, all links or all in-place tabs. */
  items: readonly TabItem[];
  /** Content at the end of the tab bar, outside the tab list. */
  aside?: ReactNode;
  /** Content at the START of the tab bar, outside the tab list: the mirror of
   *  `aside`, for a strip whose extra control belongs before the tabs rather
   *  than after them (Knowledge's version strip loads *older* versions, which
   *  sit on the left of an oldest-first strip, so "Older" at the trailing end
   *  read backwards). */
  lead?: ReactNode;
  /** Pulls the first tab's label onto the container's own left edge.
   *
   *  A tab pads 12px so its hover ground clears the label, which means the
   *  first label starts 12px inside everything else in the column. Under a head
   *  band (the shape every settings screen in the suite takes) that is a
   *  visible misalignment, and each product was correcting it with the same
   *  negative margin. Leave it off for a strip inside a card, where the padding
   *  is what keeps the tabs off the card's edge. */
  flush?: boolean;
  /** Session-storage key for remembering uncontrolled in-place selection. */
  remember?: string;
  /** Replaces same-page history for links, or asks onNavigate to replace; defaults to false. */
  replace?: boolean;
  /** Current URL used to resolve tab links during server rendering. */
  baseHref?: string;
  /** Optional router callback for ordinary link clicks, receiving the resolved URL and history mode. */
  onNavigate?: (href: string, options: {
  /** Whether the router should replace the current history entry. */
  replace: boolean;
}) => void;
}
/** `panel` is how a TabPanel says it exists: a tab points at its panel with
 * aria-controls only once one is mounted, because Tabs used as a page's
 * section switch (Arctic's Notes, Summary, Transcript) has no panels, and a
 * reference to an element that is not there is invalid ARIA. */
const TabContext = createContext<{ id: string; value?: string; links: boolean; panel: (value: string) => () => void } | null>(null);

/** Renders keyboard-accessible in-place tabs or a linked navigation strip with overflow scrolling. */
export function Tabs({ label, value, defaultValue, onValueChange, variant = "line", size = "default", activation = "auto", items, aside, lead, flush = false, remember, replace = false, baseHref, onNavigate, children, className, id: suppliedId, ...props }: TabsProps) {
  const generatedId = useId();
  const id = suppliedId ?? generatedId;
  const { locale } = useLocale();
  const links = items.some(item => item.href !== undefined);
  if (links && items.some(item => item.href === undefined)) throw new Error("Tabs items must be all links or all in-place tabs.");
  const [own, setOwn] = useState(defaultValue);
  const selected = value === null ? undefined : tabValue(items, value ?? own);
  const [focused, setFocused] = useState<string>();
  const [location, setLocation] = useState(baseHref);
  const strip = useRef<HTMLDivElement & HTMLElement>(null);
  const [cut, setCut] = useState({ start: false, end: false });
  const choices = items.filter(item => !item.disabled).map(item => item.value).join("\0");

  useEffect(() => {
    if (!remember || links || value !== undefined) return;
    const saved = safeSession.get(remember);
    if (saved !== null && choices.split("\0").includes(saved)) setOwn(saved);
  }, [remember, links, value, choices]);
  useEffect(() => {
    const sync = () => setLocation(baseHref ?? window.location.href);
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, [baseHref]);
  useEffect(() => {
    const list = strip.current;
    if (!list) return;
    const update = () => {
      const distance = Math.abs(list.scrollLeft);
      setCut({ start: distance > 1, end: distance + list.clientWidth < list.scrollWidth - 1 });
    };
    // A tab that changes width (a font arriving, a count growing) moves the bar with it. That alone never
    // starts a glide; it only retargets one already under way, as the newly selected tab turns bold.
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => { update(); placeIndicator(list, false); });
    observer?.observe(list);
    for (const child of list.children) observer?.observe(child);
    list.addEventListener("scroll", update, { passive: true });
    list.addEventListener("transitionend", settleIndicator);
    update();
    return () => { observer?.disconnect(); list.removeEventListener("scroll", update); list.removeEventListener("transitionend", settleIndicator); };
  }, [items]);
  useEffect(() => {
    const list = strip.current;
    if (!list) return;
    placeIndicator(list, true);
    if (!selected) return;
    const tab = document.getElementById(tabIds(id, selected).tab);
    // Scroll only the tab strip. scrollIntoView would also move the page.
    if (!tab) return;
    const bounds = list.getBoundingClientRect();
    const rect = tab.getBoundingClientRect();
    if (rect.left < bounds.left + 4) list.scrollLeft += rect.left - bounds.left - 4;
    else if (rect.right > bounds.right - 4) list.scrollLeft += rect.right - bounds.right + 4;
  }, [selected, id, items]);

  const select = (next: string) => {
    if (value === undefined) setOwn(next);
    if (!links && remember) safeSession.set(remember, next);
    if (next !== selected) onValueChange?.(next);
  };
  // Panels written as Tabs' own children are known while rendering, so the server's markup pairs them; a
  // panel further down says so when it mounts.
  const ownPanels = new Set(Children.toArray(children).flatMap(child => isValidElement<TabPanelProps>(child) && child.type === TabPanel ? [child.props.value] : []));
  const [panels, setPanels] = useState<ReadonlySet<string>>(() => new Set());
  const panel = (value: string) => {
    setPanels(current => new Set(current).add(value));
    return () => setPanels(current => { const next = new Set(current); next.delete(value); return next; });
  };
  const content = items.map(item => {
    const active = item.value === selected;
    const ids = tabIds(id, item.value);
    const body = <>{item.icon != null && <span className="fx-tab-icon" aria-hidden="true">{item.icon}</span>}<span className="fx-tab-label">{item.label}</span>{item.count !== undefined && <span className="fx-count">{item.count.toLocaleString(locale)}</span>}</>;
    const shared = { id: ids.tab, className: "fx-tab", title: item.title, "data-current": active || undefined, "aria-disabled": item.disabled || undefined };
    if (links) {
      const href = location ? tabHref(location, item.href!) : item.href!;
      return <a key={item.value} {...shared} href={item.disabled ? undefined : href} role={item.disabled ? "link" : undefined} aria-current={active ? "page" : undefined} tabIndex={item.disabled ? -1 : undefined}
        onClick={event => {
          if (item.disabled) { event.preventDefault(); return; }
          if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
          const target = new URL(href, window.location.href);
          if (onNavigate) { event.preventDefault(); onNavigate(href, { replace }); }
          else if (replace && target.origin === window.location.origin && target.pathname === window.location.pathname) {
            event.preventDefault();
            window.history.replaceState(window.history.state, "", href);
            setLocation(window.location.href);
          }
          select(item.value);
        }}>{body}</a>;
    }
    return <button key={item.value} {...shared} type="button" role="tab" disabled={item.disabled} aria-selected={active} aria-controls={ownPanels.has(item.value) || panels.has(item.value) ? ids.panel : undefined}
      tabIndex={item.value === (tabValue(items, focused ?? selected)) ? 0 : -1}
      onDoubleClick={item.onDoubleClick}
      onFocus={() => setFocused(item.value)}
      onClick={() => select(item.value)}
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const next = tabKey(items, item.value, event.key, activation, readingDirection(event.currentTarget));
        if (!next) return;
        event.preventDefault();
        document.getElementById(tabIds(id, next.focus).tab)?.focus();
        if (next.select !== undefined) select(next.select);
      }}>{body}</button>;
  });
  const listProps = { className: "fx-tab-list", "aria-label": label, "data-cut-start": cut.start || undefined, "data-cut-end": cut.end || undefined };
  return <TabContext.Provider value={{ id, value: selected, links, panel }}><div {...props} id={id} className={cx("fx-tabs", className)} data-variant={variant} data-size={size} data-flush={flush || undefined}>
    <div className="fx-tabs-bar">
      {lead !== undefined && <div className="fx-tabs-lead">{lead}</div>}
      {links ? <nav {...listProps} ref={strip}>{content}</nav> : <div {...listProps} ref={strip} role="tablist" aria-orientation="horizontal" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined); }}>{content}</div>}
      {aside !== undefined && <div className="fx-tabs-aside">{aside}</div>}
    </div>
    {children}
  </div></TabContext.Provider>;
}

/** Places the strip's one selection bar under its current tab, through custom properties and data
 * attributes React never renders, so the server markup and the bar before hydration are untouched.
 * The bar glides only when it moves to a different tab after its first placement; a resize mid-glide
 * (the new tab turning bold) retargets the same glide, and the strip is still again once it lands. */
function placeIndicator(list: HTMLElement, moved: boolean) {
  const tab = list.querySelector<HTMLElement>(":scope > [data-current]");
  if (!tab) { delete list.dataset.indicator; delete list.dataset.indicatorFor; return; }
  const before = list.dataset.indicatorFor;
  // Measure first and write after: a read between the writes would settle the bar's new place before
  // the glide is switched on, and only part of the move would animate.
  const x = tab.offsetLeft, width = tab.offsetWidth;
  const glide = moved && before !== undefined && before !== tab.id;
  if (glide) list.dataset.indicator = "glide";
  else if (list.dataset.indicator !== "glide") list.dataset.indicator = "still";
  list.style.setProperty("--fx-tab-x", `${x}px`);
  list.style.setProperty("--fx-tab-w", `${width}px`);
  list.dataset.indicatorFor = tab.id;
}
const settleIndicator = (event: TransitionEvent) => {
  const list = event.currentTarget as HTMLElement;
  if (event.target === list && event.pseudoElement === "::after" && list.dataset.indicator === "glide") list.dataset.indicator = "still";
};

export interface TabPanelProps extends ComponentProps<"div"> {
  /** Value of the tab that reveals this panel. */
  value: string;
}
/** Keeps a tab's content mounted and hides it while another tab is selected. */
export function TabPanel({ value, className, children, ...props }: TabPanelProps) {
  const context = useContext(TabContext);
  if (!context) throw new Error("TabPanel must be inside Tabs.");
  const { panel } = context;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => panel(value), [value]);
  const ids = tabIds(context.id, value);
  return <div {...props} id={ids.panel} className={cx("fx-tab-panel", className)} role={context.links ? undefined : "tabpanel"} aria-labelledby={ids.tab} tabIndex={0} hidden={context.value !== value}>{children}</div>;
}

/** Client islands for Navigation.tsx. Markup stays on the server, including
 * native details behaviour without JavaScript. Kept here to share the group's
 * single client boundary without making Pagination and Steps client modules. */
export function AccordionBehaviour({ id, type, value, onValueChange }: {
  /** DOM ID of the accordion root containing direct details children. */
  id: string;
  /** Allows a single open section or multiple open sections. */
  type: "single" | "multiple";
  /** Controlled values of the open sections. */
  value?: readonly string[];
  /** Reports the values of all open sections after a toggle. */
  onValueChange?: (value: string[]) => void;
}) {
  const callbacks = useRef({ value, onValueChange });
  callbacks.current = { value, onValueChange };
  useEffect(() => {
    const root = document.getElementById(id);
    if (!root) return;
    return bindAccordion(root, type, () => callbacks.current);
  }, [id, type]);
  useEffect(() => {
    if (value === undefined) return;
    document.getElementById(id)?.querySelectorAll<HTMLDetailsElement>(":scope > details").forEach(detail => { detail.open = value.includes(detail.dataset.value!); });
  }, [id, value]);
  return null;
}

/** Tracks the visible heading and enhances contents links with focus and optional history updates. */
export function AnchorBehaviour({ id, ids, offset, updateHistory }: {
  /** DOM ID of the navigation root containing the anchor links. */
  id: string;
  /** Heading DOM IDs to observe, in document order. */
  ids: readonly string[];
  /** Top offset in pixels used for heading tracking and navigation. */
  offset: number;
  /** Adds the selected heading hash to browser history after a link click. */
  updateHistory: boolean;
}) {
  const key = ids.join("\0");
  useEffect(() => {
    const root = document.getElementById(id);
    if (!root) return;
    const headings = key.split("\0").map(key => document.getElementById(key)).filter((heading): heading is HTMLElement => !!heading);
    const links = Array.from(root.querySelectorAll<HTMLAnchorElement>("a"));
    const stop = observeAnchors(headings, offset, current => links.forEach(link => {
      if (link.dataset.anchor === current) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    }));
    const click = (event: MouseEvent) => {
      const link = (event.target as Element).closest<HTMLAnchorElement>("a");
      if (!link || !links.includes(link) || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const heading = document.getElementById(link.dataset.anchor!);
      if (!heading) return;
      event.preventDefault();
      focusAnchor(heading, offset);
      if (updateHistory) window.history.pushState(window.history.state, "", link.hash);
    };
    root.addEventListener("click", click);
    return () => { stop(); root.removeEventListener("click", click); };
  }, [id, key, offset, updateHistory]);
  return null;
}
