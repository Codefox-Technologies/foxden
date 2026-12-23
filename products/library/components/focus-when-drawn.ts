/**
 * After a navigation, a refresh or an editor still connecting, the element is not there yet when the
 * action settles. It looks each frame, and gives up after `ms`, or as soon as the person has put the focus
 * somewhere themselves; `yieldToPerson: false` is for a page that has just arrived.
 */
export function focusWhenDrawn(find: () => HTMLElement | null | undefined, { ms = 10000, yieldToPerson = true }: { ms?: number; yieldToPerson?: boolean } = {}): Promise<boolean> {
  const until = performance.now() + ms;
  const from = document.activeElement;
  return new Promise((resolve) => {
    const look = () => {
      const now = document.activeElement;
      if (yieldToPerson && now !== from && now !== document.body && now !== null) return resolve(false);
      const target = find();
      if (target) {
        target.focus();
        return resolve(document.activeElement === target);
      }
      if (performance.now() > until) return resolve(false);
      requestAnimationFrame(look);
    };
    look();
  });
}
