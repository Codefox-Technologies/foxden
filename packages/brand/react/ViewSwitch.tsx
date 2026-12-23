"use client";

import { createContext, useCallback, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { Icon } from "./icons";
import { readChoice, writeChoice } from "./storage";
import { ViewSwitcher } from "./ViewSwitcher";
import type { ControlSize } from "./vocabulary";

/** The two ways a list of what happened can be drawn. */
export type ListView = "table" | "timeline";
/** Both views, in the order the switch shows them. */
export const LIST_VIEWS: readonly ListView[] = ["table", "timeline"];

/** The switch's words; anything not named stays English. */
export interface ViewSwitchWords {
  /** The group's accessible name. */
  view: string;
  table: string;
  timeline: string;
}
export const VIEW_SWITCH_WORDS: ViewSwitchWords = { view: "View", table: "Table", timeline: "Timeline" };

const listeners = new Set<() => void>();
/** The view this browser remembers for a list, or `fallback` when it remembers none (or an old build's word). */
export function rememberedView(storageKey: string, fallback: ListView): ListView {
  return readChoice(storageKey, LIST_VIEWS) ?? fallback;
}
/** Remembers a person's choice for one list, and tells every switch and frame on the page. */
export function rememberView(storageKey: string, view: ListView): void {
  writeChoice(storageKey, view);
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  // Another tab's choice reaches this one too.
  const onStorage = () => listener();
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * Remembered in this browser under `storageKey`. The server and the first paint draw `fallback`; the remembered
 * choice follows once hydrated.
 */
export function useListView(storageKey: string, fallback: ListView): [ListView, (view: ListView) => void] {
  const view = useSyncExternalStore(subscribe, () => rememberedView(storageKey, fallback), () => fallback);
  const choose = useCallback((next: ListView) => rememberView(storageKey, next), [storageKey]);
  return [view, choose];
}

const ViewContext = createContext<{ view: ListView; choose: (view: ListView) => void } | null>(null);

/** Holds one list's view for the switch and the panes inside it. */
export function ViewFrame({ storageKey, defaultView = "timeline", children }: {
  /** Where this browser remembers the choice, one key a list ("admin.audit.view"). */
  storageKey: string;
  /** The view drawn until the person picks one; defaults to timeline. */
  defaultView?: ListView;
  /** The switch, wherever the list's toolbar puts it, and a `ViewPane` for each view. */
  children: ReactNode;
}) {
  const [view, choose] = useListView(storageKey, defaultView);
  const value = useMemo(() => ({ view, choose }), [view, choose]);
  return <ViewContext.Provider value={value}>{children}</ViewContext.Provider>;
}

/** One view's drawing, mounted only while it is the chosen one, so its toolbar and fields are never in the page twice. */
export function ViewPane({ view, children }: {
  /** The view this pane draws. */
  view: ListView;
  /** The list drawn this way. */
  children: ReactNode;
}) {
  const frame = useContext(ViewContext);
  if (!frame) throw new Error("ViewPane belongs inside a ViewFrame.");
  return frame.view === view ? <>{children}</> : null;
}

/**
 * Table or Timeline for a list that offers both: the suite's `ViewSwitcher` with the two views' words and marks, put in
 * the list's toolbar. Inside a `ViewFrame` it follows and sets the frame's choice, which each person's browser
 * remembers per list; alone, pass `value` and `onValueChange`. Draw it only where the list offers both views.
 */
export function ViewSwitch({ value, onValueChange, words, size = "sm", className }: {
  /** The chosen view, when no `ViewFrame` holds it. */
  value?: ListView;
  /** Called with the chosen view, when no `ViewFrame` holds it. */
  onValueChange?: (view: ListView) => void;
  /** The switch's words in the product's language. */
  words?: Partial<ViewSwitchWords>;
  /** Control register; defaults to sm, a toolbar's. */
  size?: ControlSize;
  /** Additional classes on the switch. */
  className?: string;
}) {
  const frame = useContext(ViewContext);
  const w = { ...VIEW_SWITCH_WORDS, ...words };
  const current = frame?.view ?? value ?? "timeline";
  const pick = (next: string) => {
    const view = LIST_VIEWS.find(v => v === next);
    if (!view) return;
    frame?.choose(view);
    onValueChange?.(view);
  };
  return <ViewSwitcher label={w.view} size={size} className={className} value={current} onValueChange={pick} views={[
    { value: "table", label: w.table, icon: <Icon name="table" /> },
    { value: "timeline", label: w.timeline, icon: <Icon name="history" /> },
  ]} />;
}
