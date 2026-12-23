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
 * The suite's toast stack; the queue is `toast-store.ts`.
 * Both live regions are always mounted: a region created with its content is announced unreliably. Errors go in
 * the assertive one. At most four are drawn; older ones keep their clocks.
 * F8 takes the keyboard to the newest toast. One closed from the keyboard hands its focus to the next, or back to
 * where it was, never to <body>. A toast rewritten in place is a new node, so the regions announce it.
 * While a modal dialog is open the stack is drawn inside it (`useModalToasts`): outside it would be under the top
 * layer and inert (`modal-layer.ts`).
 */
const VISIBLE = TOAST_LIMIT;

/** How long a dismissed toast is kept drawn: its exit (`--fx-motion`) plus slack. */
const EXIT_MS = 200;

/** One stack, in the same place in every product: the bottom corner at the start of the page, over the rail's foot, so it never covers a title, a toolbar or a Send button; on a phone, under the top bar. While a modal dialog or the palette is open the stack is drawn above it, still pressable (`modal-layer.ts`). */
export function Toaster({ placement = "corner", drawCheck = false }: {
  /** Where the stack sits; defaults to the corner. `"top"` (top centre) only for a surface with its own bar along the bottom edge, such as a signing dock or a softphone. */
  placement?: "corner" | "top";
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

function ToastStack({ placement, drawCheck, popover = false }: { placement: "corner" | "top"; drawCheck: boolean; popover?: boolean }) {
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
  // A toast that leaves the queue is drawn a moment longer so it can fade; the store never waits on the view.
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
      className={`fx-toaster fx-toaster-${placement}`}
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
      {item.lead ?? (
        <span className="fx-toast-glyph" aria-hidden="true">
          {drawCheck && item.tone === "success" ? <Icon name="check" size={12} /> : GLYPH[item.tone]}
        </span>
      )}
      {/* Keyed by its words, so a rewrite is a new node and the live region announces it. */}
      <div className="fx-toast-body" key={`${item.message}\u0000${item.description ?? ""}`}>
        <p className="fx-toast-title">{item.message}</p>
        {item.description && <p className="fx-toast-desc">{item.description}</p>}
      </div>
      {item.action?.href !== undefined ? (
        <a className="fx-btn fx-btn-xs" href={item.action.href} target={item.action.target ?? "_blank"} rel="noopener noreferrer" onClick={(event) => close(item.id, event.currentTarget)}>
          {item.action.label}
        </a>
      ) : item.action && (
        <button
          type="button"
          className="fx-btn fx-btn-xs"
          onClick={(event) => {
            close(item.id, event.currentTarget);
            item.action?.onClick?.();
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
