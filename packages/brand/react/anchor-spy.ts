/** Document-order heading positions, measured against the viewport. */
export type AnchorPosition = { id: string; top: number };

export function currentAnchor(headings: readonly AnchorPosition[], offset = 80, atEnd = false): string | undefined {
  if (atEnd) return headings.at(-1)?.id;
  return headings.filter(heading => heading.top <= offset).at(-1)?.id ?? headings[0]?.id;
}

function scrollContainer(heading: HTMLElement): HTMLElement | null {
  const win = heading.ownerDocument.defaultView!;
  for (let parent = heading.parentElement; parent; parent = parent.parentElement) {
    if (parent === heading.ownerDocument.scrollingElement) break;
    if (/(auto|scroll|overlay)/.test(win.getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight) return parent;
  }
  return null;
}

/** Focus without the browser's implicit scrolling, then apply the offset once.
 * This also works when a product scrolls its main pane instead of the window. */
export function focusAnchor(heading: HTMLElement, offset: number): void {
  const root = scrollContainer(heading);
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  const top = heading.getBoundingClientRect().top - (root?.getBoundingClientRect().top ?? 0) - offset;
  (root ?? heading.ownerDocument.defaultView!).scrollBy({ top, behavior: "instant" });
}

/** Observe headings, with a passive scroll reconciliation for short sections,
 * page ends and jumps that cross the observer's entire intersection band. */
export function observeAnchors(headings: readonly HTMLElement[], offset: number, change: (id: string | undefined) => void): () => void {
  if (!headings.length) { change(undefined); return () => {}; }
  const win = headings[0]!.ownerDocument.defaultView!;
  const doc = headings[0]!.ownerDocument;
  const root = scrollContainer(headings[0]!);
  let frame = 0;
  const update = () => {
    frame = 0;
    const scroller = root ?? doc.scrollingElement;
    const height = root?.clientHeight ?? win.innerHeight;
    const scrollTop = root?.scrollTop ?? win.scrollY;
    const atEnd = !!scroller && scroller.scrollHeight > height && scrollTop + height >= scroller.scrollHeight - 2;
    const top = root?.getBoundingClientRect().top ?? 0;
    change(currentAnchor(headings.map(heading => ({ id: heading.id, top: heading.getBoundingClientRect().top - top })), offset, atEnd));
  };
  const schedule = () => { if (!frame) frame = win.requestAnimationFrame(update); };
  // Only a scroll that moves the headings counts: the page, or a pane that holds them. A list scrolling inside a
  // section (ten thousand rows in a specimen) moves no heading, and measuring them on its every frame forced layout.
  const scrolled = (event: Event) => {
    const target = event.target as Node | null;
    if (target === doc || target === root || target?.contains?.(headings[0]!)) schedule();
  };
  const observer = typeof IntersectionObserver === "undefined" ? undefined : new IntersectionObserver(schedule, { root, rootMargin: `-${Math.max(0, offset)}px 0px 0px 0px`, threshold: [0, 1] });
  headings.forEach(heading => observer?.observe(heading));
  win.addEventListener("scroll", scrolled, { passive: true, capture: true });
  win.addEventListener("resize", schedule);
  update();
  return () => {
    observer?.disconnect();
    win.cancelAnimationFrame(frame);
    win.removeEventListener("scroll", scrolled, true);
    win.removeEventListener("resize", schedule);
  };
}
