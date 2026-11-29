"use client";

import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import Link from "next/link";
import { cx } from "./cx";
import { Icon } from "./icons";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "./Popover";
import { breadcrumbParts } from "./frame-state";
import { useLocale } from "./locale";

/** The frame's only interactive part. A separate intrinsic-width probe prevents
 * collapse/expand oscillation; Menu owns arrows, typeahead, Escape and focus return.
 */
export interface BreadcrumbItem {
  /** Visible ancestor or current-page name. */
  label: ReactNode;
  /** Ancestor destination; the final item is always rendered as the current page. */
  href?: string
}
export interface BreadcrumbsProps extends ComponentProps<"nav"> {
  /** Trail from the root to the current page, with middle ancestors collapsed when needed. */
  items: readonly BreadcrumbItem[]
}
/** Responsive ancestor trail with a keyboard-accessible overflow menu for hidden ancestors. */
export function Breadcrumbs({ items, className, ref, ...props }: BreadcrumbsProps) {
  const m = useLocale().messages.navigation;
  const container = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const [constrained, setConstrained] = useState(false);
  useLayoutEffect(() => {
    const node = container.current;
    const probe = measure.current;
    if (!node || !probe) return;
    const check = () => setConstrained(probe.getBoundingClientRect().width > node.clientWidth);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(node);
    observer.observe(probe);
    return () => observer.disconnect();
  }, [items]);
  const { visible, hidden } = breadcrumbParts(items.length, constrained);
  const baseline = breadcrumbParts(items.length).visible;
  const separator = <span className="fx-crumb-separator" aria-hidden="true"><Icon name="chevron-right" size={12} /></span>;
  return <nav aria-label={m.breadcrumb} {...props} ref={ref} className={cx("fx-breadcrumbs", className)}>
    <div ref={container} className="fx-crumb-container">
      <div className="fx-crumb-probe" aria-hidden="true" inert><div ref={measure} className="fx-crumb-measure">
        {baseline.map((index, position) => <span className="fx-crumb" key={index}>{position > 0 && separator}<span className={index === items.length - 1 ? "fx-crumb-current" : "fx-crumb-link"}>{items[index]!.label}</span>{position === 0 && items.length > 4 && <span className="fx-crumb-more">…</span>}</span>)}
      </div></div>
      <ol className="fx-crumb-list">
        {visible.map((index, position) => <li key={index} className="fx-crumb">
          {position > 0 && separator}
          {position === 1 && hidden.length > 0 && <>
            <Menu>
              <MenuTrigger className="fx-crumb-more" aria-label={m.showHiddenAncestors}>…</MenuTrigger>
              <MenuContent aria-label={m.hiddenAncestors}>
                {hidden.map(i => items[i]!.href ? <MenuItem asChild key={i}><Link href={items[i]!.href!}>{items[i]!.label}</Link></MenuItem> : <MenuItem key={i} disabled>{items[i]!.label}</MenuItem>)}
              </MenuContent>
            </Menu>{separator}
          </>}
          {index === items.length - 1 ? <span className="fx-crumb-current" aria-current="page" title={typeof items[index]!.label === "string" ? items[index]!.label : undefined}>{items[index]!.label}</span> : items[index]!.href ? <Link className="fx-crumb-link" href={items[index]!.href!}>{items[index]!.label}</Link> : <span className="fx-crumb-link">{items[index]!.label}</span>}
        </li>)}
      </ol>
    </div>
  </nav>;
}
