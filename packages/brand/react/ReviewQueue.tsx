"use client";

import Link from "next/link";
import { useEffect, useId, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { buttonClass } from "./controls";
import { cx } from "./cx";
import { Icon } from "./icons";
import { ignoresBareKey, modalOpen } from "./keys";
import { reviewKey } from "./review-keys";

/**
 * What waits for a person. The part never releases, sends back or undoes anything itself: the product does, and
 * offers Undo where it has one. A row marked `resolving` folds away and `onResolved` says when it has gone, so the
 * product drops it from its list. `ReviewPanel` goes inside `<Drawer open onClose>` from `./Dialog`.
 */

export interface ReviewQueueItem {
  /** Stable id, handed back to `onOpen` and `onResolved`. */
  id: string;
  /** The item's name. */
  title: ReactNode;
  /** One line of the thing itself: a post's words, an email's subject and preview. */
  line?: ReactNode;
  /** The row's small print: its kind, when, how many, who asked and when. */
  meta?: ReactNode;
  /** The thing's picture or a drawn thumb (decorative), drawn in the row's thumb frame. */
  thumb?: ReactNode;
  /** A large, still picture or scaled PreviewFrame. The queue becomes cards when any item supplies one. */
  preview?: ReactNode;
  /** A page to open instead of `onOpen` (the row is then a link). */
  href?: string;
}

export interface ReviewQueueProps {
  /** The items, first first. */
  items: readonly ReviewQueueItem[];
  /** The list's accessible name ("Waiting for you"). */
  label: string;
  /** Opens an item's review (a row without `href`). */
  onOpen?: (id: string) => void;
  /** The item being released or sent back: its row resolves and folds away. */
  resolving?: string | null;
  /** Called once the resolving row has folded away. */
  onResolved?: (id: string) => void;
  /** The word that appears on a row as the pointer or focus reaches it; defaults to "Review". */
  goLabel?: string;
  /** The empty queue's heading; defaults to "Nothing waits for you.". */
  emptyTitle?: string;
  /** The empty queue's line; defaults to "Everything that goes out has had a yes from a person.". */
  emptyHint?: string;
  /** Additional classes on the list. */
  className?: string;
  /**
   * The page's keys are the queue's while nothing else holds the focus (no field, no open dialog, the focus on the
   * page itself): J or K puts the focus on the first row, where Enter opens it. Nothing opens from the page itself.
   * For the one queue a page offers with its key hint shown; once a row has the focus the list's own keys move on.
   */
  pageKeys?: boolean;
}

/** The row control a key moves to: every row's link or button, in order. */
const rowsOf = (list: HTMLElement | null) => [...(list?.querySelectorAll<HTMLElement>(".fx-review-row") ?? [])];

/** The queue of what waits for a person, each row showing the thing itself. */
export function ReviewQueue({ items, label, onOpen, resolving = null, onResolved, goLabel = "Review", emptyTitle = "Nothing waits for you.", emptyHint = "Everything that goes out has had a yes from a person.", className, pageKeys = false }: ReviewQueueProps) {
  const list = useRef<HTMLOListElement>(null);
  const some = items.length > 0;
  useEffect(() => {
    if (!pageKeys || !some) return;
    const onKey = (event: KeyboardEvent) => {
      if (ignoresBareKey(event) || event.shiftKey || modalOpen()) return;
      const active = document.activeElement as HTMLElement | null;
      if (active && active !== document.body && active !== document.documentElement && active.tagName !== "MAIN") return;
      const first = rowsOf(list.current)[0];
      if ((event.key === "j" || event.key === "k") && first) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [pageKeys, some]);
  if (!items.length) {
    return (
      <div className={cx("fx-review-empty", className)}>
        <span className="fx-review-empty-mark" aria-hidden="true"><Icon name="check" size={20} /></span>
        <div><b>{emptyTitle}</b><span>{emptyHint}</span></div>
      </div>
    );
  }
  const onKeyDown = (event: ReactKeyboardEvent<HTMLOListElement>) => {
    if (ignoresBareKey(event)) return;
    // A held Enter opens the row once: its repeats would land in the review it opened.
    if (reviewKey(event) === "hold") { event.preventDefault(); return; }
    const down = event.key === "j" || event.key === "ArrowDown";
    const up = event.key === "k" || event.key === "ArrowUp";
    if (!down && !up) return;
    const rows = rowsOf(list.current);
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const next = rows[Math.min(rows.length - 1, Math.max(0, at + (down ? 1 : -1)))];
    if (next) { event.preventDefault(); next.focus(); }
  };
  return (
    <ol ref={list} className={cx("fx-review-list", items.some((item) => item.preview != null) && "fx-review-cards", className)} aria-label={label} onKeyDown={onKeyDown}>
      {items.map((item, i) => (
        <ReviewRow key={item.id} item={item} index={i} goLabel={goLabel} onOpen={onOpen} resolving={resolving === item.id} onResolved={onResolved} />
      ))}
    </ol>
  );
}

function ReviewRow({ item, index, goLabel, onOpen, resolving, onResolved }: { item: ReviewQueueItem; index: number; goLabel: string; onOpen?: (id: string) => void; resolving: boolean; onResolved?: (id: string) => void }) {
  const li = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!resolving) return;
    const node = li.current;
    const still = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    let folding: Animation | undefined;
    // The row shows its check first, then folds; without motion it simply goes once the check has been seen.
    const timer = setTimeout(() => {
      if (still || !node?.animate) return onResolved?.(item.id);
      folding = node.animate([{ height: `${node.offsetHeight}px`, opacity: 1 }, { height: "0px", opacity: 0 }], { duration: 280, easing: "cubic-bezier(.4,0,.2,1)", fill: "forwards" });
      folding.onfinish = () => onResolved?.(item.id);
    }, still ? 480 : 200);
    return () => { clearTimeout(timer); folding?.cancel(); };
  }, [resolving, item.id, onResolved]);
  const inner = (
    <>
      {item.preview == null ? <span className="fx-review-thumb">{item.thumb}</span> : null}
      <span className="fx-review-main">
        <span className="fx-review-title">{item.title}</span>
        {item.line ? <span className="fx-review-line">{item.line}</span> : null}
        {item.meta ? <span className="fx-review-meta">{item.meta}</span> : null}
      </span>
      <span className="fx-review-go" aria-hidden="true">
        {item.preview != null
          ? <span className={buttonClass({ size: "sm" })}>{goLabel} <Icon name="chevron-right" size={14} /></span>
          : <><span>{goLabel}</span><Icon name="chevron-right" size={14} /></>}
      </span>
    </>
  );
  return (
    <li ref={li} className="fx-review-item" data-state={resolving ? "resolving" : undefined} style={{ ["--fx-review-i" as string]: index }}>
      {item.preview != null ? <div className="fx-review-thumb fx-review-preview" inert>{item.preview}</div> : null}
      {item.href ? (
        <Link href={item.href} className="fx-review-row">{inner}</Link>
      ) : (
        <button type="button" className="fx-review-row" onClick={() => onOpen?.(item.id)}>{inner}</button>
      )}
    </li>
  );
}

export interface ReviewPanelProps {
  /** The heading ("Waiting for you"). */
  heading: string;
  /** A state mark before the heading (a product's waiting mark). */
  mark?: ReactNode;
  /** Where this item sits in the queue: "4 of 7". */
  position?: { index: number; total: number };
  /** How far through the queue the person is, from 0 to 1, drawn as a thin bar under the head. */
  progress?: number;
  /** Moves to the previous item; the button is off when absent. */
  onPrevious?: () => void;
  /** Moves to the next item; the button is off when absent. */
  onNext?: () => void;
  /** Closes the drawer. */
  onClose: () => void;
  /** The item: who asked and why, what it is, what would go out. */
  children?: ReactNode;
  /** Changes with the item, so its body slides in from the side it came from. */
  itemKey?: string;
  /** The side the item came from: 1 the next one, -1 the previous. */
  direction?: 1 | -1;
  /** Releases the item; the Release button is not drawn without it. */
  onRelease?: () => void;
  /** The item has just been released: the button says so, in green. */
  released?: boolean;
  /** Opens the product's send-back step; the Send back button is not drawn without it. */
  onSendBack?: () => void;
  /** Replaces the foot (the product's send-back form, say). */
  foot?: ReactNode;
  /**
   * Words drawn in the foot above its buttons, so what Release does is read where it is pressed: who it reaches and
   * when (the line a confirmation would have asked), or a choice of when. Not drawn while `foot` replaces the buttons.
   */
  footNote?: ReactNode;
  /** The queue is empty: the all-clear moment instead of an item. */
  clear?: boolean;
  /** Binds R, B, J and K while the panel holds the focus (`useReviewKeys`); defaults to true. Off while `foot` replaces the buttons. */
  keys?: boolean;
  /** Words, each with its English default: the buttons, the keys and the all-clear. */
  words?: Partial<typeof REVIEW_WORDS>;
  /** Additional classes on the panel. */
  className?: string;
}

/** The panel's words, in English; a product passes its own in `words`. */
export const REVIEW_WORDS = {
  of: "of",
  previous: "Previous",
  next: "Next",
  close: "Close",
  release: "Release",
  released: "Released",
  sendBack: "Send back",
  keyRelease: "release",
  keySendBack: "send back",
  keyNext: "next",
  clearTitle: "Nothing waits for you.",
  clearHint: "Everything that goes out has had a yes from a person.",
};

/** One item's review, drawn inside the library's drawer: head, item, and the foot that releases it. */
export function ReviewPanel({ heading, mark, position, progress, onPrevious, onNext, onClose, children, itemKey, direction = 1, onRelease, released = false, onSendBack, foot, footNote, clear = false, keys = true, words, className }: ReviewPanelProps) {
  const w = { ...REVIEW_WORDS, ...words };
  const root = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const headingId = useId();
  // The focus is on the item, never on Release: an Enter pressed or held as the panel opens must press nothing. A
  // new item takes the focus when the panel held it, or when it fell out with the item that left.
  useEffect(() => {
    const panel = root.current;
    const node = body.current;
    if (!panel || !node) return;
    const active = document.activeElement;
    if (!active || active === document.body || panel.contains(active)) node.focus({ preventScroll: true });
  }, [itemKey]);
  useReviewKeys(root, { onRelease: released ? undefined : onRelease, onSendBack, onNext, onPrevious }, keys && !clear && foot == null);
  const icon = (name: "chevron-up" | "chevron-down" | "x", label: string, act?: () => void) => (
    <button type="button" className="fx-btn fx-btn-ghost fx-btn-icon fx-btn-sm" aria-label={label} title={label} disabled={!act} onClick={act}>
      <Icon name={name} size={16} />
    </button>
  );
  return (
    <div ref={root} className={cx("fx-review-panel", className)}>
      <header className="fx-review-head">
        <div className="fx-review-head-text">
          {mark}
          <h2 className="fx-review-heading" id={headingId}>{heading}</h2>
          {position && !clear ? <p className="fx-review-position">{position.index} {w.of} {position.total}</p> : null}
        </div>
        <div className="fx-review-head-actions">
          {clear ? null : icon("chevron-up", w.previous, onPrevious)}
          {clear ? null : icon("chevron-down", w.next, onNext)}
          {icon("x", w.close, onClose)}
        </div>
        {progress != null ? <span className="fx-review-progress" aria-hidden="true"><i style={{ inlineSize: `${Math.max(0, Math.min(1, progress)) * 100}%` }} /></span> : null}
      </header>
      {clear ? (
        <div className="fx-review-body fx-review-clear">
          <span className="fx-review-clear-mark" aria-hidden="true"><Icon name="check" size={30} /></span>
          <h3 className="fx-review-clear-title">{w.clearTitle}</h3>
          <p>{w.clearHint}</p>
        </div>
      ) : (
        <div key={itemKey} ref={body} className="fx-review-body" role="region" aria-labelledby={headingId} tabIndex={-1} data-autofocus data-direction={direction === -1 ? "back" : "on"}>{children}</div>
      )}
      {clear ? null : (
        <footer className="fx-review-foot">
          {foot ?? (
            <>
              {footNote != null ? <div className="fx-review-foot-note">{footNote}</div> : null}
              <p className="fx-review-keys" aria-hidden="true">
                {onRelease ? <span><kbd className="fx-kbd">R</kbd> {w.keyRelease}</span> : null}
                {onSendBack ? <span><kbd className="fx-kbd">B</kbd> {w.keySendBack}</span> : null}
                <span><kbd className="fx-kbd">J</kbd><kbd className="fx-kbd">K</kbd> {w.keyNext}</span>
              </p>
              {onSendBack ? (
                <button type="button" className="fx-btn fx-btn-secondary" onClick={onSendBack}><Icon name="undo-2" size={16} />{w.sendBack}</button>
              ) : null}
              {onRelease ? (
                <button type="button" className="fx-btn fx-btn-primary fx-review-release" data-state={released ? "released" : undefined} onClick={released ? undefined : onRelease} aria-disabled={released || undefined}>
                  <Icon name="check" size={16} />{released ? w.released : w.release}
                </button>
              ) : null}
            </>
          )}
        </footer>
      )}
    </div>
  );
}

/**
 * R releases, B sends back, J or down moves to the next item, K or up to the previous. Nothing is claimed while
 * typing, inside a menu, or when the focus is elsewhere; `[` is the rail's, never bound. A held R, B or Enter acts
 * once.
 */
export function useReviewKeys(panel: RefObject<HTMLElement | null>, actions: { onRelease?: () => void; onSendBack?: () => void; onNext?: () => void; onPrevious?: () => void }, enabled = true): void {
  const latest = useRef(actions);
  latest.current = actions;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      const root = panel.current;
      if (!root || ignoresBareKey(event)) return;
      const focus = document.activeElement;
      if (!focus || !root.contains(focus)) return;
      const a = latest.current;
      const run = (act?: () => void) => { if (!act) return; event.preventDefault(); act(); };
      const act = reviewKey(event);
      if (act === "hold") event.preventDefault();
      else if (act === "release") run(a.onRelease);
      else if (act === "sendBack") run(a.onSendBack);
      else if (act === "next") run(a.onNext);
      else if (act === "previous") run(a.onPrevious);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panel, enabled]);
}
