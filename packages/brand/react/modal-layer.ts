/**
 * The modal `<dialog>`s open right now, newest last. `showModal()` makes everything outside the dialog inert, even
 * a popover shown above it, so a toast drawn by the page could not be pressed. While a modal is open the page's
 * `Toaster` steps aside and the topmost `DialogContent` draws the same stack inside itself (`useModalToasts`).
 * `DialogContent` reports here; a product that calls `showModal()` itself should too.
 */

let open: readonly HTMLDialogElement[] = [];
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** A modal opened (after `showModal()`); it becomes the topmost. */
export function enterModal(node: HTMLDialogElement): void {
  open = [...open.filter((other) => other !== node), node];
  emit();
}

/** A modal closed or left the page. */
export function leaveModal(node: HTMLDialogElement): void {
  if (!open.includes(node)) return;
  open = open.filter((other) => other !== node);
  emit();
}

/** Where the toast stack is drawn: the topmost open modal, or null for the page itself. */
export function topModal(): HTMLDialogElement | null {
  return open.at(-1) ?? null;
}

export function noModal(): null {
  return null;
}

/** How the page's `Toaster` draws its stack, for a dialog to draw it the same way; null with no Toaster mounted. */
export type ToasterSettings = { placement: "corner" | "top"; drawCheck: boolean };
let toaster: ToasterSettings | null = null;

/** Called by a mounted `Toaster`; the returned function unmounts it. */
export function mountToaster(settings: ToasterSettings): () => void {
  toaster = settings;
  emit();
  return () => {
    if (toaster !== settings) return;
    toaster = null;
    emit();
  };
}

export function mountedToaster(): ToasterSettings | null {
  return toaster;
}

export function subscribeModals(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
