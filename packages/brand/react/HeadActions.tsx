"use client";

import { Children, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { buttonClass } from "./controls";
import { cx } from "./cx";
import { Icon } from "./icons";

/** How many secondaries a head of 600px or more draws beside its primary; the rest wait behind More. */
export const HEAD_ACTIONS_INLINE = 3;

export interface HeadActionsProps {
  /** The head's one primary action, always in sight, last. */
  primary?: ReactNode;
  /** The secondary actions, most used first: the first three inline in a wide head and the rest behind More; all of them behind More in a head under 600px. Any nodes, server ones included (a form, a link, a dialog's trigger); each is drawn once. */
  children?: ReactNode;
  /** The More button's words. */
  moreLabel?: string;
  /** Classes on the actions' row. */
  className?: string;
}

/** The presses inside a panel that count as its menu's items, in reading order. */
const ITEMS = "a[href], button:not([disabled]), input[type=submit]:not([disabled]), [role=button]:not([aria-disabled=true])";

/**
 * A page head's actions. Four or five head buttons wrapped on a phone into ragged rows that left the primary alone on
 * a line; here the primary always stays, and in a head narrower than 600px (a container query on `.fx-page-head`) the
 * secondaries fold behind one More button into a panel under it. A wider head draws at most three secondaries beside
 * the primary (`HEAD_ACTIONS_INLINE`; six buttons do not fit beside a title and wrapped under it): the rest, pass the
 * most used first, wait behind More, a destructive one keeping its colour there. Each secondary is rendered once and
 * moved, never copied, so a form keeps its state and a dialog's trigger its dialog. The open panel is a menu: its
 * presses read as rows (`role=menu`, each a `menuitem`), the arrow keys, Home and End move through them, and a press
 * closes it (one that opens a dialog closes it when the dialog closes). Escape or a press outside closes the panel and
 * Escape returns focus to More. Put it in `PageHeader`'s `actions`.
 */
export function HeadActions({ primary, children, moreLabel = "More", className }: HeadActionsProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const panel = useId();
  const moreId = useId();
  useEffect(() => {
    if (!open) return;
    const home = root.current;
    // Which box is the open panel: the whole row of secondaries in a narrow head, the overflow in a wide one.
    const rest = home?.querySelector<HTMLElement>(".fx-head-actions-rest");
    const over = home?.querySelector<HTMLElement>(".fx-head-actions-over");
    const box = rest && getComputedStyle(rest).display !== "contents" ? rest : over;
    if (!home || !box) return;
    const items = Array.from(box.querySelectorAll<HTMLElement>(ITEMS)).filter((item) => !item.closest("dialog"));
    box.setAttribute("role", "menu");
    box.setAttribute("aria-labelledby", moreId);
    for (const item of items) {
      item.setAttribute("role", "menuitem");
      item.tabIndex = -1;
    }
    let waiting: HTMLDialogElement | null = null;
    const close = (focusMore: boolean) => {
      setOpen(false);
      if (focusMore) more.current?.focus();
    };
    const away = (e: PointerEvent) => {
      if (!home.contains(e.target as Node)) setOpen(false);
    };
    const keys = (e: KeyboardEvent) => {
      if (waiting) return;
      if (e.key === "Escape") return close(true);
      const at = items.indexOf(document.activeElement as HTMLElement);
      if (e.key === "Tab" && at >= 0) return setOpen(false);
      const to = e.key === "ArrowDown" ? (at + 1) % items.length
        : e.key === "ArrowUp" ? (at <= 0 ? items.length - 1 : at - 1)
        : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : -1;
      if (to < 0 || !items.length || (at < 0 && document.activeElement !== more.current)) return;
      e.preventDefault();
      items[to]?.focus();
    };
    // One that opens a dialog keeps the menu drawn until that dialog closes, whether the dialog is inside it or elsewhere
    // on the page; then the menu closes and focus returns to More.
    const pressed = (e: MouseEvent) => {
      const item = (e.target as Element).closest?.("[role=menuitem]");
      if (!item || !box.contains(item)) return;
      requestAnimationFrame(() => {
        const dialog = Array.from(document.querySelectorAll<HTMLDialogElement>("dialog[open]")).find((node) => !node.contains(home));
        if (!dialog) return close(false);
        waiting = dialog;
        dialog.addEventListener("close", () => { waiting = null; close(true); }, { once: true });
      });
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", keys);
    box.addEventListener("click", pressed);
    // Opened by keyboard or pointer, the first item takes focus, as a menu's does.
    if (document.activeElement === more.current || !document.activeElement || document.activeElement === document.body) items[0]?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", keys);
      box.removeEventListener("click", pressed);
      box.removeAttribute("role");
      box.removeAttribute("aria-labelledby");
      for (const item of items) {
        item.removeAttribute("role");
        item.removeAttribute("tabindex");
      }
    };
  }, [open, moreId]);
  const rest = Children.toArray(children);
  const lead = rest.slice(0, HEAD_ACTIONS_INLINE);
  const over = rest.slice(HEAD_ACTIONS_INLINE);
  return (
    <div ref={root} className={cx("fx-head-actions", className)} data-open={open || undefined} data-over={over.length ? "" : undefined}>
      {rest.length ? (
        <>
          <div id={panel} className="fx-head-actions-rest">
            <div className="fx-head-actions-lead">{lead}</div>
            {over.length ? <div className="fx-head-actions-over">{over}</div> : null}
          </div>
          <button ref={more} id={moreId} type="button" className={buttonClass({ variant: "secondary", className: "fx-head-more" })} aria-haspopup="menu" aria-expanded={open} aria-controls={panel} onClick={() => setOpen((was) => !was)}>
            {moreLabel}
            <Icon name="chevron-down" size={16} />
          </button>
        </>
      ) : null}
      {primary}
    </div>
  );
}
