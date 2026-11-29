/** Breadcrumb indices, independent of rendering. The current page is always last.
 * Long trails retain the root and parent; constrained trails retain root and current.
 */
export function breadcrumbParts(length: number, constrained = false): { visible: number[]; hidden: number[] } {
  const all = Array.from({ length: Math.max(0, length) }, (_, i) => i);
  if (length <= 2 || (!constrained && length <= 4)) return { visible: all, hidden: [] };
  const visible = constrained ? [0, length - 1] : [0, length - 2, length - 1];
  return { visible, hidden: all.filter(i => !visible.includes(i)) };
}
