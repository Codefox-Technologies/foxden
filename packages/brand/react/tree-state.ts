import { menuTypeahead, rove, type MenuSearch } from './overlay.ts';
import { logicalKey, type LocaleDirection } from './locale-defaults.ts';

/** The navigation half of Vulpes' PageTree, without routes or persistence.
 * IDs are unique across the tree. Only visible nodes enter keyboard order. */
export interface TreeNode {
  id: string;
  label: string;
  children?: readonly TreeNode[];
  href?: string;
}
export type VisibleNode = TreeNode & { parentId: string | null; level: number };

export function visibleTree(items: readonly TreeNode[], expanded: readonly string[]): VisibleNode[] {
  const open = new Set(expanded);
  const result: VisibleNode[] = [];
  const visit = (nodes: readonly TreeNode[], parentId: string | null, level: number) => {
    for (const node of nodes) {
      result.push({ ...node, parentId, level });
      if (node.children && open.has(node.id)) visit(node.children, node.id, level + 1);
    }
  };
  visit(items, null, 1);
  return result;
}

/** Under rtl a branch opens to the left, so ArrowLeft expands and ArrowRight collapses. */
export function treeKey(items: readonly TreeNode[], expanded: readonly string[], current: string, input: string,
  search: MenuSearch = { text: '', at: 0 }, now = 0, direction: LocaleDirection = 'ltr') {
  const key = logicalKey(input, direction);
  const nodes = visibleTree(items, expanded);
  const index = nodes.findIndex(node => node.id === current);
  const node = nodes[index];
  const result: { focus?: string; expanded: string[]; activate?: string; handled: boolean; search: MenuSearch } = {
    focus: node?.id, expanded: [...expanded], handled: false, search,
  };
  if (!node) return result;
  const next = rove(key, nodes.length, index, false);
  if (next !== null) {
    result.focus = nodes[next]?.id;
    result.handled = true;
    result.search = { text: '', at: 0 };
  } else if (key === 'ArrowRight') {
    result.handled = true;
    if (node.children?.length) {
      if (!expanded.includes(node.id)) result.expanded.push(node.id);
      else result.focus = node.children[0]?.id;
    }
  } else if (key === 'ArrowLeft') {
    result.handled = true;
    if (node.children?.length && expanded.includes(node.id)) result.expanded = expanded.filter(id => id !== node.id);
    else result.focus = node.parentId ?? node.id;
  } else if (key === '*') {
    result.handled = true;
    result.expanded = [...new Set([...expanded, ...nodes.filter(sibling => sibling.parentId === node.parentId && sibling.children?.length).map(sibling => sibling.id)])];
  } else if (key === 'Enter' || key === ' ') {
    result.handled = true;
    result.activate = node.id;
  } else if (key.length === 1 && /\S/.test(key)) {
    const found = menuTypeahead(nodes.map(item => item.label), index, key, search, now);
    result.search = { text: found.text, at: found.at };
    result.focus = found.index === null ? node.id : nodes[found.index]?.id;
    result.handled = true;
  }
  return result;
}
