/** Apart from the drag library, so a module can use these without loading it. */
import type { Box } from "@/lib/ui/sortable";

/** A copy of `el` that keeps what its fields hold (a clone drops a typed value). */
export function cloneWithValues(el: HTMLElement): HTMLElement {
  const copy = el.cloneNode(true) as HTMLElement;
  const from = el.querySelectorAll<HTMLInputElement>("input, textarea"), to = copy.querySelectorAll<HTMLInputElement>("input, textarea");
  from.forEach((f, i) => { if (to[i]) to[i]!.value = f.value; });
  return copy;
}

export function scrollParent(el: Element | null, axis: "vertical" | "horizontal"): Element | null {
  for (let n = el?.parentElement; n && n !== document.body; n = n.parentElement) {
    const s = getComputedStyle(n);
    if (/(auto|scroll)/.test(axis === "vertical" ? s.overflowY : s.overflowX)) return n;
  }
  return null;
}

/** Measured from the list's own start, whatever positions either of them. */
export function boxIn(list: HTMLElement, el: HTMLElement, axis: "vertical" | "horizontal"): Box {
  const l = list.getBoundingClientRect(), r = el.getBoundingClientRect();
  return axis === "vertical" ? { pos: r.top - l.top + list.scrollTop, size: r.height } : { pos: r.left - l.left + list.scrollLeft, size: r.width };
}
