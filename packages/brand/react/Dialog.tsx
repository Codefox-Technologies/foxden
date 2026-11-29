"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { cx } from "./cx";
import { enterModal, leaveModal } from "./modal-layer";
import { useModalToasts } from "./Toaster";
import { useLocale } from "./locale";
import { confirmOptions, outside, type ConfirmOptions } from "./overlay";
import { slotOrButton } from "./slot";
import { useOpenState } from "./open-state";

/**
 * The suite's modal layer: Dialog, Drawer, ConfirmDialog and `useConfirm()`,
 * on the native `<dialog>`, wearing `css/ui.css`'s `fx-dialog*`. `showModal()`
 * gives the top layer, `inert` behind, Escape and focus return for nothing.
 *
 * Behaviour that is not obvious from the code:
 * - Content mounts on open and unmounts after close, so a form's
 *   `defaultValue` is the server's current value on every open; it is held
 *   through the exit transition so the card does not empty as it slides out.
 * - A backdrop click dismisses only when the press ALSO started on the
 *   backdrop: a text selection dragged out of the card is not a dismissal.
 * - Tab wraps inside. A native modal lets Tab leave for the browser chrome,
 *   and a signing ceremony in Corsac must keep focus inside.
 * - `aria-modal` is set while open so `keys.ts`'s `modalOpen()` stands the
 *   global shortcuts down. Without `showModal` (jsdom) it opens as a plain
 *   `open` element so tests still see it.
 */

const EXIT_MS = 280; // --fx-motion-slow, plus a frame

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Tab off either end of `dialog` comes back in at the other. */
function wrapTab(event: KeyboardEvent<HTMLDialogElement>, dialog: HTMLDialogElement) {
  if (event.key !== "Tab" || event.defaultPrevented) return;
  // A dialog opened from inside this one handles its own Tab.
  if ((event.target as Element).closest("dialog") !== dialog) return;
  const list = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => el.getClientRects().length > 0 && el.closest("dialog") === dialog,
  );
  const first = list[0];
  const last = list[list.length - 1];
  if (!first || !last) return;
  const active = document.activeElement;
  if (event.shiftKey ? active === first || active === dialog : active === last) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

type DialogState = {
  open: boolean;
  setOpen: (open: boolean) => void;
  titleId: string;
  descriptionId: string;
  titled: boolean;
  described: boolean;
  setTitled: (on: boolean) => void;
  setDescribed: (on: boolean) => void;
};

const DialogContext = createContext<DialogState | null>(null);

function useDialogState(part: string): DialogState {
  const state = useContext(DialogContext);
  if (!state) throw new Error(`<${part}> must be inside a <Dialog>`);
  return state;
}

/** Close the enclosing dialog from code inside it. */
export function useDialogClose(): () => void {
  const { setOpen } = useDialogState("useDialogClose");
  return useCallback(() => setOpen(false), [setOpen]);
}

/** Provides controlled or uncontrolled open state for the shared dialog parts. */
export function Dialog({
  children,
  ...state
}: {
  /** Controlled open state. */
  open?: boolean;
  /** Initial open state when uncontrolled; defaults to false. */
  defaultOpen?: boolean;
  /** Called when the requested open state changes. */
  onOpenChange?: (open: boolean) => void;
  /** Called whenever it closes — Escape, the backdrop, a close control. */
  onClose?: () => void;
  /** Dialog parts sharing this open-state context. */
  children: ReactNode;
}) {
  const [open, setOpen] = useOpenState(state);
  const titleId = useId();
  const descriptionId = useId();
  const [titled, setTitled] = useState(false);
  const [described, setDescribed] = useState(false);
  const value = useMemo(
    () => ({ open, setOpen, titleId, descriptionId, titled, described, setTitled, setDescribed }),
    [open, setOpen, titleId, descriptionId, titled, described],
  );
  return <DialogContext.Provider value={value}>{children}</DialogContext.Provider>;
}

type Triggerish = ComponentProps<"button"> & {
  /** Merges button behaviour into one child element instead of rendering a button. */
  asChild?: boolean;
};

function control(state: boolean, { asChild, children, onClick, ...props }: Triggerish, set: (open: boolean) => void) {
  return slotOrButton(asChild, children, {
    ...props,
    onClick: (event: MouseEvent<HTMLButtonElement>) => {
      onClick?.(event);
      if (!event.defaultPrevented) set(state);
    },
  });
}

/** Opens the enclosing Dialog from a button or slotted child. */
export function DialogTrigger(props: Triggerish) {
  const { open, setOpen } = useDialogState("DialogTrigger");
  return control(true, { "aria-haspopup": "dialog", "aria-expanded": open, ...props }, setOpen);
}

/** Closes the enclosing Dialog from a button or slotted child. */
export function DialogClose(props: Triggerish) {
  const { setOpen } = useDialogState("DialogClose");
  return control(false, props, setOpen);
}

export type DialogContentProps = Omit<ComponentProps<"dialog">, "open" | "role"> & {
  /** Width: sm 400, md 520 (default), lg 720, xl 1040 — or the drawer's. */
  size?: "sm" | "md" | "lg" | "xl";
  /** `drawer` is a full-height panel from the edge; a dialog otherwise. */
  variant?: "dialog" | "drawer";
  /** Edge used by a drawer; defaults to "right". */
  side?: "right" | "left";
  /** false: neither Escape nor the backdrop closes it (work in flight). */
  dismissible?: boolean;
  /** Draws a corner close button with this accessible name. */
  closeLabel?: string;
  /** Accessible dialog role; use alertdialog for an immediate decision, defaults to dialog. */
  role?: "dialog" | "alertdialog";
};

const CloseIcon = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);

/** Renders a native modal dialog or drawer with focus and dismissal handling. */
export function DialogContent({
  size = "md",
  variant = "dialog",
  side = "right",
  dismissible = true,
  closeLabel,
  role = "dialog",
  className,
  children,
  onCancel,
  onClose,
  onClick,
  onPointerDown,
  onKeyDown,
  ...rest
}: DialogContentProps) {
  const state = useDialogState("DialogContent");
  const ref = useRef<HTMLDialogElement>(null);
  // The page's toasts, drawn in here while this is the topmost modal (modal-layer.ts says why).
  const toasts = useModalToasts(ref);
  const last = useRef<ReactNode>(null);
  if (state.open) last.current = children;
  const [present, setPresent] = useState(state.open);
  const pressedBackdrop = useRef(false);
  // A close() we made ourselves: its event arrives a task later, possibly
  // after the dialog has been opened again (one confirm straight after
  // another), and must not be read as the user closing the new one.
  const closing = useRef(false);

  useEffect(() => {
    if (state.open) return setPresent(true);
    const native = typeof HTMLDialogElement !== "undefined" && "showModal" in HTMLDialogElement.prototype;
    if (!native) return setPresent(false);
    const timer = setTimeout(() => setPresent(false), EXIT_MS);
    return () => clearTimeout(timer);
  }, [state.open]);

  // Cancelling the native `cancel` event is not enough to hold a dialog that cannot be
  // dismissed: Chromium's close-watcher rule honours it once per user activation, and
  // Escape is not an activation, so the second or third press closed a busy dialog. A
  // prevented Escape keydown never becomes a close request. It is heard on the document
  // because a control disabled mid-work drops focus to <body>, out of the dialog's reach;
  // an Escape inside another dialog (one opened from this one) is that dialog's own.
  useEffect(() => {
    if (dismissible || !state.open) return;
    const hold = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const owner = event.target instanceof Element ? event.target.closest("dialog") : null;
      if (owner && owner !== ref.current) return;
      event.preventDefault();
    };
    document.addEventListener("keydown", hold);
    return () => document.removeEventListener("keydown", hold);
  }, [dismissible, state.open]);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (state.open && !node.open) {
      if (typeof node.showModal === "function") {
        node.showModal();
        enterModal(node);
      } else node.setAttribute("open", "");
      node.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    } else if (!state.open) {
      // Closed by Escape the dialog is already shut by the time this runs; it leaves either way.
      leaveModal(node);
      if (!node.open) return;
      if (typeof node.close === "function") {
        closing.current = true;
        node.close();
      } else node.removeAttribute("open");
    }
  }, [state.open, present]);
  // A dialog unmounted while open (its owner went away) leaves the toast stack's layer too.
  useEffect(() => {
    const node = ref.current;
    return () => {
      if (node) leaveModal(node);
    };
  }, [present]);

  if (!state.open && !present) return null;

  const classes = cx(
    "fx-dialog",
    variant === "drawer" && "fx-dialog-drawer",
    variant === "drawer" && side === "left" && "fx-dialog-drawer-left",
    size !== "md" && `fx-dialog-${size}`,
    className,
  );

  return (
    <dialog
      ref={ref}
      role={role}
      aria-modal={state.open || undefined}
      aria-labelledby={state.titled ? state.titleId : undefined}
      aria-describedby={state.described ? state.descriptionId : undefined}
      className={classes}
      {...rest}
      onCancel={(event) => {
        // A dialog opened inside this one (an "Edit list…" in a form's dialog) is cancelling, not this one.
        if (event.target !== event.currentTarget) return;
        onCancel?.(event);
        if (!dismissible) event.preventDefault();
      }}
      // Fires for Escape and for every close(), so the caller's state cannot
      // drift from what is on screen. React hands an inner dialog's close to
      // this one too: closing that one leaves this one open.
      onClose={(event) => {
        if (event.target !== event.currentTarget) return;
        onClose?.(event);
        if (closing.current) closing.current = false;
        else if (state.open) state.setOpen(false);
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (ref.current) wrapTab(event, ref.current);
      }}
      onPointerDown={(event) => {
        onPointerDown?.(event);
        const node = ref.current;
        pressedBackdrop.current =
          !!node && event.target === node && outside(node.getBoundingClientRect(), event.clientX, event.clientY);
      }}
      onClick={(event) => {
        onClick?.(event);
        const node = ref.current;
        const release =
          !!node && event.target === node && outside(node.getBoundingClientRect(), event.clientX, event.clientY);
        if (dismissible && pressedBackdrop.current && release) state.setOpen(false);
        pressedBackdrop.current = false;
      }}
    >
      {state.open ? children : last.current}
      {closeLabel ? (
        <button
          type="button"
          className="fx-btn fx-btn-ghost fx-btn-icon fx-dialog-x"
          aria-label={closeLabel}
          onClick={() => state.setOpen(false)}
        >
          {CloseIcon}
        </button>
      ) : null}
      {toasts}
    </dialog>
  );
}

/** Provides the heading used to label the enclosing dialog. */
export function DialogTitle({ className, ...props }: ComponentProps<"h2">) {
  const { titleId, setTitled } = useDialogState("DialogTitle");
  useEffect(() => {
    setTitled(true);
    return () => setTitled(false);
  }, [setTitled]);
  return <h2 id={titleId} className={cx("fx-dialog-title", className)} {...props} />;
}

/** Associates explanatory text with the enclosing dialog. */
export function DialogDescription({ className, ...props }: ComponentProps<"p">) {
  const { descriptionId, setDescribed } = useDialogState("DialogDescription");
  useEffect(() => {
    setDescribed(true);
    return () => setDescribed(false);
  }, [setDescribed]);
  return <p id={descriptionId} className={cx("fx-dialog-desc", className)} {...props} />;
}

/** Groups the dialog actions in the shared footer layout. */
export function DialogFooter({ className, ...props }: ComponentProps<"div">) {
  return <div className={cx("fx-dialog-foot", className)} {...props} />;
}

/**
 * A drawer's sticky head: its title, a line under it, whatever controls go on
 * the right (prev/next), and the close button. Admin's record drawers,
 * generalised.
 */
export function DrawerHeader({
  title,
  subtitle,
  actions,
  closeLabel: suppliedClose,
}: {
  /** Heading displayed above the content. */
  title: ReactNode;
  /** Supporting text associated with the drawer title. */
  subtitle?: ReactNode;
  /** Action controls displayed at the trailing edge. */
  actions?: ReactNode;
  /** Accessible name of the close button; defaults to "Close". */
  closeLabel?: string;
}) {
  const { setOpen } = useDialogState("DrawerHeader");
  const close = useLocale().messages.overlays.close;
  const closeLabel = suppliedClose ?? close;
  return (
    <header className="fx-dialog-head">
      <div className="fx-dialog-head-text">
        <DialogTitle>{title}</DialogTitle>
        {subtitle ? <div className="fx-dialog-sub">{subtitle}</div> : null}
      </div>
      <div className="fx-dialog-head-actions">
        {actions}
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-icon" aria-label={closeLabel} title={closeLabel} onClick={() => setOpen(false)}>
          {CloseIcon}
        </button>
      </div>
    </header>
  );
}

/** A full-height panel from the edge, over the table it was opened from. */
export function Drawer({
  open,
  onClose,
  children,
  ...content
}: {
  /** Controlled open state. */
  open: boolean;
  /** Called when the surface requests to close. */
  onClose: () => void;
  /** Content rendered inside the component. */
  children: ReactNode;
} & Omit<DialogContentProps, "variant">) {
  return (
    <Dialog open={open} onClose={onClose}>
      <DialogContent variant="drawer" {...content}>
        {children}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The step in front of something that cannot be undone. Cancel holds the
 * focus when the action is destructive, so Enter on a dialog somebody has not
 * read yet does nothing; a `primary` confirmation focuses its own button. The
 * caller closes it (`open={false}`) from `onConfirm` — or keeps it open with
 * `busy` while the work runs.
 * @property title - Question naming the action being confirmed, displayed as the dialog heading.
 * @property cancelLabel - Text on the button that dismisses without confirming; defaults to "Cancel".
 */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel: suppliedConfirm,
  cancelLabel: suppliedCancel,
  tone = "danger",
  busy,
  busyLabel: suppliedBusy,
  onConfirm,
  onCancel,
}: Omit<ConfirmOptions, "message"> & {
  /** Controlled open state. */
  open: boolean;
  /** Explanation of the action and its consequences. */
  message?: ReactNode;
  /** Holds the dialog while work is pending: Escape and the backdrop do nothing, both buttons say they are unavailable and keep the focus, and a status line says so. */
  busy?: boolean;
  /** The status line while busy; defaults to "Working…". */
  busyLabel?: string;
  /** Called when the confirmation action is pressed. */
  onConfirm: () => void;
  /** Called when cancelled or dismissed. */
  onCancel: () => void;
}) {
  const m = useLocale().messages.overlays;
  const confirmLabel = suppliedConfirm ?? m.confirm, cancelLabel = suppliedCancel ?? m.cancel, busyLabel = suppliedBusy ?? m.working;
  const danger = tone === "danger";
  // aria-disabled, not disabled: a disabled button drops its focus to <body>, from where
  // the keyboard user has lost their place and Escape no longer reaches the dialog.
  const held = busy ? ({ "aria-disabled": true } as const) : {};
  return (
    <Dialog open={open} onClose={onCancel}>
      <DialogContent size="sm" role="alertdialog" dismissible={!busy}>
        <DialogTitle>{title}</DialogTitle>
        {message ? <DialogDescription className="fx-dialog-message">{message}</DialogDescription> : null}
        {/* Mounted for as long as the caller manages busy, so the change is announced. Empty,
            its margins collapse into the footer's and it takes no room. */}
        {busy !== undefined ? <p className="fx-hint fx-dialog-status" role="status">{busy ? busyLabel : ""}</p> : null}
        <DialogFooter>
          <button type="button" className="fx-btn" data-autofocus={danger ? "" : undefined} {...held} onClick={busy ? undefined : onCancel}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={danger ? "fx-btn fx-btn-danger" : "fx-btn fx-btn-primary"}
            data-autofocus={danger ? undefined : ""}
            {...held}
            aria-busy={busy || undefined}
            onClick={busy ? undefined : onConfirm}
          >
            {busy ? <span className="fx-spinner" aria-hidden="true" /> : null}
            {confirmLabel}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** `await confirm("Delete this rule? It cannot be undone.")` — true when confirmed. */
export type Confirm = (prompt: string | ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<Confirm | null>(null);

/**
 * Mount once, near the root, and `useConfirm()` anywhere below replaces
 * `window.confirm` one for one. The native prompt is an operating-system
 * modal: unstyleable, suppressible by the browser after a few in a row (so a
 * delete can go through with no question asked), and inside one of these
 * dialogs it is a second blocking layer whose dismissal leaves focus wherever
 * the browser likes.
 */
export function ConfirmProvider({ children }: {
  /** Content rendered inside the component. */
  children: ReactNode;
}) {
  const [request, setRequest] = useState<{ options: ConfirmOptions; resolve: (ok: boolean) => void } | null>(null);
  const confirm = useCallback<Confirm>(
    (prompt) =>
      new Promise<boolean>((resolve) => {
        setRequest((previous) => {
          previous?.resolve(false);
          return { options: confirmOptions(prompt), resolve };
        });
      }),
    [],
  );
  const settle = (ok: boolean) => {
    request?.resolve(ok);
    setRequest(null);
  };
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <ConfirmDialog
        open={!!request}
        {...(request?.options ?? { title: "" })}
        onConfirm={() => settle(true)}
        onCancel={() => settle(false)}
      />
    </ConfirmContext.Provider>
  );
}

/** Rendering without a provider is fine (a unit test of a row); asking is not. */
const unprovided: Confirm = () => Promise.reject(new Error("useConfirm() needs a <ConfirmProvider> above it"));

export function useConfirm(): Confirm {
  return useContext(ConfirmContext) ?? unprovided;
}

/**
 * For a submit button that must ask first: holds the submit, asks, and on a
 * yes submits the same form with the same button (so its `formAction`, name
 * and value still apply). `onClick={guardSubmit(confirm, "Delete it?")}`.
 */
export function guardSubmit(confirm: Confirm, prompt: string | ConfirmOptions) {
  return (event: MouseEvent<HTMLButtonElement>) => {
    const button = event.currentTarget;
    const form = button.form;
    if (!form) return;
    event.preventDefault();
    void confirm(prompt).then((ok) => {
      if (ok) form.requestSubmit(button);
    });
  };
}
