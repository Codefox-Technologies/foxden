/**
 * The modal `<dialog>`s open right now, newest last, so the toast stack can be drawn above them.
 *
 * `showModal()` puts a dialog in the browser's top layer and makes everything outside it inert.
 * No z-index reaches past the top layer, and a popover shown above the dialog from outside it is
 * still inert (measured in Chromium): a toast raised while a dialog or the
 * palette was open sat under the backdrop, and its Undo could not be pressed. So while a modal is
 * open the page's `Toaster` steps aside and the topmost `DialogContent` draws the same stack
 * inside itself (`useModalToasts`), as a manual popover: in the top layer above that dialog, and
 * pressable because it is the dialog's own. Not a portal, because `react-dom`'s types are not in
 * every product. `DialogContent` reports here; a product that opens a `<dialog>` with
 * `showModal()` itself should too.
 *
 * Headless, so tests/toaster-modal.test.mjs runs it in Node.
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
export type ToasterSettings = { placement: "bottom" | "top"; drawCheck: boolean };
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
