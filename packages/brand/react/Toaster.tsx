"use client";

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Icon } from "./icons";
import { useLocale } from "./locale";
import { mountToaster, mountedToaster, noModal, subscribeModals, topModal } from "./modal-layer";
import {
  TOAST_LIMIT,
  dismissToast,
  getServerToasts,
  getToasts,
  pauseToasts,
  resumeToasts,
  subscribeToasts,
  withLeaving,
  type RenderedToast,
  type ToastItem,
} from "./toast-store";

export { dismissToast, errorMessage, isOffline, toast, toastError } from "./toast-store";
export type { ToastOptions, ToastTone } from "./toast-store";

/**
 * The suite's toast stack (`.fx-toast*` in ui.css); the queue is `toast-store.ts`.
 * Both live regions are always mounted: a region created with its content is
 * announced unreliably. Errors go in the assertive one. At most four are drawn;
 * older ones keep their clocks rather than queueing.
 *
 * F8 takes the keyboard to the newest toast, as Radix's viewport does. A toast
 * closed from the keyboard hands its focus to the next one, or back to where it
 * was before it came into the stack, never to <body>. A toast rewritten in place
 * ("Saving…" to "Saved") redraws its words as a new node, which the regions'
 * `aria-relevant="additions"` announces as an addition would be.
 *
 * While a modal dialog is open (the palette, a confirm) the stack is drawn inside it instead
 * (`useModalToasts`, which `DialogContent` draws) as a manual popover, so a toast sits above the
 * backdrop and its Undo can still be pressed: outside the dialog it would be under the top layer
 * and inert (`modal-layer.ts` says why nothing else works). The queue is the store's, so the same
 * toasts move across.
 */
const VISIBLE = TOAST_LIMIT;

/** How long a dismissed toast is kept drawn: its exit (`--fx-motion`) plus slack. */
const EXIT_MS = 200;

/** One stack, in the same place in every product: top centre, below the phone bar where there is one, clear of a composer, a softphone or a signing dock at the bottom edge. While a modal dialog or the palette is open the stack is drawn above it, still pressable (`modal-layer.ts`). */
export function Toaster({ placement = "top", drawCheck = false }: {
  /** Viewport edge for the toast stack; defaults to top, as in every den product. `"bottom"` only for a surface whose top edge is its own. */
  placement?: "bottom" | "top";
  /** Draws a success toast's check as a stroke that draws itself in as the toast arrives (the kit's feedback styles), instead of the ✓ character; defaults to false. */
  drawCheck?: boolean;
}) {
  useEffect(() => mountToaster({ placement, drawCheck }), [placement, drawCheck]);
  const modal = useSyncExternalStore(subscribeModals, topModal, noModal);
  return modal ? null : <ToastStack placement={placement} drawCheck={drawCheck} />;
}

/** The stack inside a modal, for `DialogContent` to draw in its `<dialog>`: only while that dialog is the topmost and a `Toaster` is mounted. */
export function useModalToasts(dialog: RefObject<HTMLDialogElement | null>): ReactNode {
  const modal = useSyncExternalStore(subscribeModals, topModal, noModal);
  const settings = useSyncExternalStore(subscribeModals, mountedToaster, noModal);
  if (!settings || !modal || modal !== dialog.current) return null;
  return <ToastStack placement={settings.placement} drawCheck={settings.drawCheck} popover />;
}

function ToastStack({ placement, drawCheck, popover = false }: { placement: "bottom" | "top"; drawCheck: boolean; popover?: boolean }) {
  const stack = useRef<HTMLElement>(null);
  const m = useLocale().messages.overlays;
  useLayoutEffect(() => {
    if (!popover) return;
    try {
      stack.current?.showPopover();
    } catch {
      // An engine without popovers: it is still drawn inside the dialog.
    }
  }, [popover]);
  // Where the keyboard was before it came into the stack, to go back to when the last toast goes.
  const back = useRef<HTMLElement | null>(null);
  const all = useSyncExternalStore(subscribeToasts, getToasts, getServerToasts);
  // A toast that leaves the queue is drawn a moment longer so it can fade out
  // rather than vanish; the store never waits on the view.
  const [seen, setSeen] = useState(all);
  const [drawn, setDrawn] = useState<RenderedToast[]>(() => withLeaving([], all.slice(-VISIBLE)));
  if (seen !== all) {
    setSeen(all);
    setDrawn(withLeaving(drawn, all.slice(-VISIBLE)));
  }
  const anyLeaving = drawn.some((entry) => entry.leaving);
  useEffect(() => {
    if (!anyLeaving) return;
    const timer = setTimeout(() => setDrawn((now) => now.filter((entry) => !entry.leaving)), EXIT_MS);
    return () => clearTimeout(timer);
  }, [anyLeaving]);
  const polite = drawn.filter((t) => t.item.tone !== "error");
  const assertive = drawn.filter((t) => t.item.tone === "error");

  useEffect(() => {
    const onF8 = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "F8" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const toasts = live(stack.current);
      const target = toasts[toasts.length - 1]?.querySelector<HTMLElement>("button");
      if (!target) return;
      event.preventDefault();
      if (!stack.current?.contains(document.activeElement)) back.current = document.activeElement as HTMLElement | null;
      target.focus();
    };
    document.addEventListener("keydown", onF8);
    return () => document.removeEventListener("keydown", onF8);
  }, []);

  /** Close a toast from inside it, handing its focus on before the node is marked leaving. */
  function close(id: string, from: HTMLElement) {
    const toast = from.closest<HTMLElement>("[data-toast-id]");
    if (toast?.contains(document.activeElement)) {
      const others = live(stack.current).filter((node) => node !== toast);
      const index = live(stack.current).indexOf(toast);
      const next = others[Math.min(index, others.length - 1)]?.querySelector<HTMLElement>(".fx-toast-close");
      const home = back.current?.isConnected ? back.current : null;
      (next ?? home)?.focus();
    }
    dismissToast(id);
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Escape") return;
    const id = (event.target as HTMLElement).closest<HTMLElement>("[data-toast-id]")?.dataset.toastId;
    if (!id) return;
    // Prevented too, or the dialog the stack is drawn in would take the same Escape as its own close.
    event.preventDefault();
    event.stopPropagation();
    close(id, event.target as HTMLElement);
  }

  return (
    <section
      ref={stack}
      popover={popover ? "manual" : undefined}
      aria-label={m.notifications}
      className={placement === "top" ? "fx-toaster fx-toaster-top" : "fx-toaster"}
      onPointerEnter={pauseToasts}
      onPointerLeave={resumeToasts}
      onFocus={(event) => {
        pauseToasts();
        const from = event.relatedTarget as HTMLElement | null;
        if (from && !event.currentTarget.contains(from)) back.current = from;
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) resumeToasts();
      }}
      onKeyDown={onKeyDown}
    >
      <ol className="fx-toast-list" aria-live="assertive" aria-relevant="additions">
        {assertive.map(({ item, leaving }) => (
          <Toast key={item.id} item={item} leaving={leaving} drawCheck={drawCheck} close={close} />
        ))}
      </ol>
      <ol className="fx-toast-list" aria-live="polite" aria-relevant="additions">
        {polite.map(({ item, leaving }) => (
          <Toast key={item.id} item={item} leaving={leaving} drawCheck={drawCheck} close={close} />
        ))}
      </ol>
    </section>
  );
}

const GLYPH: Record<ToastItem["tone"], string> = { info: "i", success: "✓", error: "!" };

/** The toasts still on screen, oldest first in each region, errors before the rest. */
function live(stack: HTMLElement | null): HTMLElement[] {
  return stack ? [...stack.querySelectorAll<HTMLElement>("[data-toast-id]:not([data-leaving])")] : [];
}

function Toast({ item, leaving, drawCheck, close }: { item: ToastItem; leaving: boolean; drawCheck: boolean; close: (id: string, from: HTMLElement) => void }) {
  const m = useLocale().messages.overlays;
  return (
    <li
      className={`fx-toast fx-toast-${item.tone}`}
      data-toast-id={item.id}
      data-leaving={leaving ? "" : undefined}
      aria-hidden={leaving || undefined}
      // Hidden from a screen reader while it fades, so out of the tab order too: its buttons took focus while hidden.
      inert={leaving || undefined}
    >
      <span className="fx-toast-glyph" aria-hidden="true">
        {drawCheck && item.tone === "success" ? <Icon name="check" size={12} /> : GLYPH[item.tone]}
      </span>
      {/* Keyed by its words, so a rewrite is a new node and the live region announces it. */}
      <div className="fx-toast-body" key={`${item.message}\u0000${item.description ?? ""}`}>
        <p className="fx-toast-title">{item.message}</p>
        {item.description && <p className="fx-toast-desc">{item.description}</p>}
      </div>
      {item.action && (
        <button
          type="button"
          className="fx-btn fx-btn-xs"
          onClick={(event) => {
            close(item.id, event.currentTarget);
            item.action?.onClick();
          }}
        >
          {item.action.label}
        </button>
      )}
      <button
        type="button"
        className="fx-toast-close"
        aria-label={m.dismissNotification}
        onClick={(event) => close(item.id, event.currentTarget)}
      >
        ×
      </button>
    </li>
  );
}
