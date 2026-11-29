"use client";

import { useId, useImperativeHandle, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { cx } from './cx';
import { Icon } from './icons';
import { isTypingTarget } from './keys';
import { treeKey, visibleTree, type TreeNode } from './tree-state';
import { readingDirection } from './locale';

/** Vulpes' navigation tree promoted without its routing, writes or storage.
 * Focus and selection are separate. Enter follows a link or selects a node; a
 * click on the chevron opens or closes a branch without following its link.
 * Expanded IDs and the current ID can each be controlled or defaulted. */
export interface TreeItem extends TreeNode {
  /** Decorative icon before this node's label. */
  icon?: ReactNode;
  /** Nested tree items revealed when this node is expanded. */
  children?: readonly TreeItem[];
}
export interface TreeProps extends Omit<ComponentProps<'ul'>, 'defaultValue' | 'onChange' | 'children'> {
  /** Accessible name of the navigation tree. */
  label: string;
  /** Root tree items and nested children, with IDs unique across the tree. */
  items: readonly TreeItem[];
  /** Controlled selected node ID, independent of keyboard focus. */
  value?: string;
  /** Initially selected node ID for uncontrolled use. */
  defaultValue?: string;
  /** Reports the node ID selected or activated by the user. */
  onValueChange?: (value: string) => void;
  /** Controlled IDs of expanded branch nodes. */
  expanded?: readonly string[];
  /** Initially expanded branch IDs for uncontrolled use; defaults to none. */
  defaultExpanded?: readonly string[];
  /** Reports all expanded branch IDs after expansion or collapse. */
  onExpandedChange?: (expanded: string[]) => void;
}
/** A keyboard-accessible navigation tree with separate focus, selection and expansion state. */
export function Tree({ label, items, value: controlled, defaultValue, onValueChange, expanded: controlledExpanded, defaultExpanded = [], onExpandedChange, className, ref, onKeyDown, ...props }: TreeProps) {
  const [own, setOwn] = useState(defaultValue);
  const [ownExpanded, setOwnExpanded] = useState<readonly string[]>(defaultExpanded);
  const value = controlled ?? own;
  const expanded = controlledExpanded ?? ownExpanded;
  const [focused, setFocused] = useState<string>();
  const root = useRef<HTMLUListElement>(null);
  const search = useRef({ text: '', at: 0 });
  const prefix = useId();
  useImperativeHandle(ref, () => root.current!, []);
  const visible = visibleTree(items, expanded);
  const tabStop = visible.find(node => node.id === focused)?.id ?? visible.find(node => node.id === value)?.id ?? visible[0]?.id;
  const changeExpanded = (next: string[]) => {
    if (controlledExpanded === undefined) setOwnExpanded(next);
    onExpandedChange?.(next);
  };
  const select = (id: string) => {
    if (controlled === undefined) setOwn(id);
    onValueChange?.(id);
  };
  const focus = (id?: string) => {
    if (!id) return;
    setFocused(id);
    [...(root.current?.querySelectorAll<HTMLElement>('[data-tree-id]') ?? [])].find(node => node.dataset.treeId === id)?.focus();
  };
  // One interactive element per item, as the APG navigation tree draws it: the row is the
  // treeitem, a link when the node has an href, so it is announced once and keeps a link's
  // middle click and address. The chevron is a pointer target only; the keys expand.
  const draw = (nodes: readonly TreeItem[], level: number): ReactNode => nodes.map((node, index) => {
    const branch = !!node.children?.length;
    const open = expanded.includes(node.id);
    const titleId = `${prefix}-${encodeURIComponent(node.id)}`;
    const groupId = `${titleId}-group`;
    const current = node.id === value;
    const Row = node.href ? 'a' : 'div';
    return <li key={node.id} role="none" className="fx-tree-node">
      <Row href={node.href} role="treeitem" aria-labelledby={titleId} aria-level={level} aria-setsize={nodes.length} aria-posinset={index + 1} aria-expanded={branch ? open : undefined} aria-selected={current} aria-current={current && node.href ? 'page' : undefined} aria-owns={branch && open ? groupId : undefined}
        tabIndex={tabStop === node.id ? 0 : -1} data-tree-id={node.id} className={cx('fx-tree-row', current && 'fx-current')} onFocus={() => setFocused(node.id)} onClick={() => { focus(node.id); select(node.id); }}>
        {branch ? <span className="fx-tree-toggle" aria-hidden="true" onClick={event => {
          event.preventDefault(); event.stopPropagation();
          focus(node.id);
          changeExpanded(open ? expanded.filter(id => id !== node.id) : [...expanded, node.id]);
        }}><Icon name={open ? 'chevron-down' : 'chevron-right'} /></span> : <span className="fx-tree-spacer" />}
        <span className="fx-tree-link"><span className="fx-tree-icon" aria-hidden="true">{node.icon}</span><span className="fx-tree-label" id={titleId} title={node.label}>{node.label}</span></span>
      </Row>
      {branch && open && <ul role="group" id={groupId} className="fx-tree-group">{draw(node.children!, level + 1)}</ul>}
    </li>;
  });
  return <ul {...props} ref={root} role="tree" aria-label={label} className={cx('fx-tree', className)} onKeyDown={event => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing || isTypingTarget(event.target)) return;
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-tree-id]');
    if (!target || target.closest('[role="tree"]') !== root.current) return;
    const result = treeKey(items, expanded, target.dataset.treeId!, event.key, search.current, Date.now(), readingDirection(target));
    if (!result.handled) return;
    event.preventDefault();
    event.stopPropagation();
    search.current = result.search;
    if (result.expanded.join('\u0000') !== expanded.join('\u0000')) changeExpanded(result.expanded);
    focus(result.focus);
    if (result.activate) {
      if (target instanceof HTMLAnchorElement && event.key === 'Enter') target.click();
      else select(result.activate);
    }
  }}>{draw(items, 1)}</ul>;
}
