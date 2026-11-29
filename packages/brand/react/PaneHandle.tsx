"use client";

import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { readingDirection, useLocale } from "./locale";
import { clamp, paneArrow, paneDrag, paneGrowth, paneKeyStep, parseNumber } from "./rail-state";
import { safeLocal, type SafeStorage } from "./storage";

/**
 * A keyboard-and-pointer drag edge for a pane whose width is a CSS variable on
 * the document (the rail, or any list pane). The variable is written live and
 * stored once on release, so a drag re-renders nothing. `collapse` lets a drag
 * past the minimum shut the pane. The arithmetic is `rail-state.ts`'s.
 */
export function PaneHandle({
  variable,
  storageKey,
  min,
  max,
  initial,
  label,
  target,
  collapse,
  className = "",
  side,
  scope,
  controls,
  store = safeLocal,
}: {
  /** CSS custom property receiving the pane width as a pixel length. */
  variable: string;
  /** Storage key for the remembered width in CSS pixels. */
  storageKey: string;
  /** Minimum expanded width in CSS pixels. */
  min: number;
  /** Maximum expanded width in CSS pixels. */
  max: number;
  /** Initial and double-click reset width in CSS pixels. */
  initial: number;
  /** Accessible name of the resize separator. */
  label: string;
  /** Returns the pane element whose width is measured for pointer resizing. */
  target: () => HTMLElement | null;
  /** Optional collapsed-state reader and toggle for dragging below the minimum. */
  collapse?: {
    /** Reads whether the pane is currently collapsed. */
    isCollapsed: () => boolean;
    /** Switches the pane between expanded and collapsed states. */
    toggle: () => void
  };
  /** Additional classes on the resize separator. */
  className?: string;
  /** Opt-in local scope and trailing pane support; existing rail output is unchanged. */
  side?: "start" | "end";
  /** Element receiving the width variable; omission writes to the document root. */
  scope?: () => HTMLElement | null;
  /** Id of the pane controlled by this separator, used for aria-controls. */
  controls?: string;
  /** Where the width is kept; the rail passes the suite's shared store (`suite-rail.ts`). */
  store?: SafeStorage;
}) {
  const resizeHint = useLocale().messages.rail.resizeHint;
  const handleRef = useRef<HTMLDivElement>(null);
  const bounds = { min, max, initial };
  const current = () => {
    const width = parseNumber(store.get(storageKey)) ?? initial;
    return scope ? clamp(width, min, max) : width;
  };

  const apply = (width: number) => {
    (scope?.() ?? document.documentElement).style.setProperty(variable, `${width}px`);
    handleRef.current?.setAttribute("aria-valuenow", String(width));
  };
  const commit = (width: number) => {
    apply(width);
    store.set(storageKey, String(width));
  };

  useEffect(() => {
    apply(clamp(current(), min, max));
    // A width chosen in another product (or tab) while this one was in the background lands when it comes back.
    const back = () => document.visibilityState === "visible" && apply(clamp(current(), min, max));
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variable, storageKey, min, max]);

  // Read on every move and key, so a page that switches dir is followed. The
  // rail passes no side: it is a start pane, on the right under rtl.
  const direction = () => paneGrowth(side, readingDirection(target()));

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    const pane = target();
    if (event.button !== 0 || !pane) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const start = pane.getBoundingClientRect().width;
    let shut = collapse?.isCollapsed() ?? false;
    let width = shut ? current() : clamp(start, min, max);
    document.documentElement.dataset.resizing = "";

    const onMove = (move: PointerEvent) => {
      const next = paneDrag(start + (move.clientX - startX) * direction(), bounds, !!collapse);
      if (collapse && next.shut !== shut) {
        shut = next.shut;
        collapse.toggle();
      }
      if (!next.shut) {
        width = next.width;
        apply(width);
      }
    };
    const controller = new AbortController();
    const onEnd = () => {
      controller.abort();
      delete document.documentElement.dataset.resizing;
      commit(width);
    };
    handle.addEventListener("pointermove", onMove, { signal: controller.signal });
    handle.addEventListener("pointerup", onEnd, { signal: controller.signal });
    handle.addEventListener("pointercancel", onEnd, { signal: controller.signal });
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const result = paneKeyStep(
      paneArrow(event.key, direction()),
      { width: current(), shift: event.shiftKey, collapsed: collapse?.isCollapsed(), collapsible: !!collapse },
      bounds,
    );
    if (!result) return;
    event.preventDefault();
    if (result.toggle) collapse?.toggle();
    if (result.width !== undefined) commit(result.width);
  }

  return (
    <div
      ref={handleRef}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-controls={controls}
      aria-valuenow={controls ? initial : undefined}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title={resizeHint}
      className={`fx-pane-handle ${className}`}
      onPointerDown={onPointerDown}
      onDoubleClick={() => {
        if (collapse?.isCollapsed()) collapse.toggle();
        commit(initial);
      }}
      onKeyDown={onKeyDown}
    />
  );
}
