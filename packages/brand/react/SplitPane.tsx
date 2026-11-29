"use client";

import { useId, useRef, useState, type ComponentProps, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { PaneHandle } from "./PaneHandle";
import { splitBounds } from "./layout-state";
import { cx } from "./cx";
import { Icon } from "./icons";
import { SectionHead } from "./Frame";
import { focusAnchor } from "./anchor-spy";
import { useLocale } from "./locale";

/** A list and a detail, both kept mounted when the viewport stacks them.
 * The first child is the resizable pane, including when side="end".
 * storageKey belongs to this split alone. PaneHandle persists its width.
 * On small screens the two jump links retain a route between list and detail.
 */
export interface SplitPaneProps extends Omit<ComponentProps<"div">, "children"> {
  /** Exactly two panes: the resizable list first, then the detail content. */
  children: [ReactNode, ReactNode];
  /** Unique storage key used to persist this split's resized width. */
  storageKey: string;
  /** Initial resizable-pane width in pixels; defaults to 320 before stored sizing is applied. */
  defaultSize?: number;
  /** Minimum resizable-pane width in pixels; defaults to 240. */
  min?: number;
  /** Maximum resizable-pane width in pixels; defaults to 560. */
  max?: number;
  /** Edge containing the resizable first child; defaults to start. */
  side?: "start" | "end";
  /** Enables collapsing the resizable pane; defaults to false. */
  collapsible?: boolean;
  /** Controlled collapsed state, effective only when collapsible is true. */
  collapsed?: boolean;
  /** Initial uncontrolled collapsed state; defaults to false. */
  defaultCollapsed?: boolean;
  /** Reports a requested change to the pane's collapsed state. */
  onCollapsedChange?: (collapsed: boolean) => void;
  /** Accessible list-pane name, also used in resize, collapse and return links. */
  label: string;
  /** Accessible detail-pane name and jump-link text; defaults to Detail. */
  detailLabel?: string;
}
/** Keeps a resizable list and detail mounted, stacking them with jump links on small screens. */
export function SplitPane({ children, storageKey, defaultSize = 320, min = 240, max = 560, side = "start", collapsible = false, collapsed, defaultCollapsed = false, onCollapsedChange, label, detailLabel: suppliedDetailLabel, className, style, ...props }: SplitPaneProps) {
  const id = useId();
  const m = useLocale().messages.layout;
  const detailLabel = suppliedDetailLabel ?? m.detail;
  const variable = `--fx-split-${id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const pane = useRef<HTMLDivElement>(null);
  const scope = useRef<HTMLDivElement>(null);
  const [ownCollapsed, setOwnCollapsed] = useState(defaultCollapsed);
  const shut = collapsible && (collapsed ?? ownCollapsed);
  const shutRef = useRef(shut);
  shutRef.current = shut;
  const bounds = splitBounds(defaultSize, min, max);
  const listId = `${id}-list`;
  const detailId = `${id}-detail`;
  const parts = children;
  if (!Array.isArray(parts) || parts.length !== 2) throw new Error("SplitPane needs exactly two children.");
  const toggle = () => {
    const next = !shutRef.current;
    if (collapsed === undefined) { shutRef.current = next; setOwnCollapsed(next); }
    onCollapsedChange?.(next);
  };
  const jump = (event: MouseEvent<HTMLAnchorElement>, targetId: string) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const target = event.currentTarget.ownerDocument.getElementById(targetId);
    if (!target) return;
    event.preventDefault();
    focusAnchor(target, 12);
  };
  return <div {...props} className={cx("fx-split-frame", className)} style={style}>
    <div ref={scope} className="fx-split" data-side={side} data-collapsed={shut || undefined} style={{ "--fx-split-size": `var(${variable}, ${bounds.initial}px)` } as CSSProperties}>
      <div ref={pane} className="fx-split-list" role="region" aria-label={label}>
        {collapsible && <button type="button" className="fx-layout-toggle fx-split-toggle" aria-expanded={!shut} aria-controls={listId} aria-label={shut ? m.expand(label) : m.collapse(label)} onClick={toggle}><Icon name={shut === (side === "end") ? "chevron-left" : "chevron-right"} /></button>}
        <div id={listId} className="fx-split-list-body" tabIndex={-1}>
          <a className="fx-split-jump" href={`#${detailId}`} onClick={event => jump(event, detailId)}>{m.goTo(detailLabel)}<Icon name="arrow-right" /></a>
          {parts[0]}
        </div>
      </div>
      <PaneHandle key={storageKey} variable={variable} storageKey={storageKey} {...bounds} label={m.resize(label)} target={() => pane.current} scope={() => scope.current} side={side} controls={listId} collapse={collapsible ? { isCollapsed: () => shutRef.current, toggle } : undefined} className="fx-split-handle" />
      <div id={detailId} className="fx-split-detail" role="region" aria-label={detailLabel} tabIndex={-1}>
        <a className="fx-split-jump" href={`#${listId}`} onClick={event => jump(event, listId)}><Icon name="arrow-left" />{m.backTo(label)}</a>
        {parts[1]}
      </div>
    </div>
  </div>;
}

export interface ListPaneProps extends Omit<ComponentProps<"section">, "title"> {
  /** Heading content for the list pane. */
  title: ReactNode;
  /** Optional count beside the heading. */
  count?: ReactNode;
  /** Optional tabs below the heading, normally Tabs with variant pills. */
  tabs?: ReactNode;
  /** Actions at the end of the list-pane heading. */
  actions?: ReactNode;
}
/** Tabs is a slot for the shared Tabs with variant="pills". */
export function ListPane({ title, count, tabs, actions, children, className, ...props }: ListPaneProps) {
  return <section {...props} className={cx("fx-list-pane", className)}>
    <div className="fx-list-pane-head"><SectionHead title={title} count={count} actions={actions} className="fx-list-pane-heading" />{tabs}</div>
    <div className="fx-list-pane-content">{children}</div>
  </section>;
}
