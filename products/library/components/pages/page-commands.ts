"use client";

import { useSyncExternalStore } from "react";
import type { PaletteCommand } from "@/packages/brand/react/CommandPalette";

/**
 * What the screen in front of the person can do, as palette rows: a page's Share, Export, Add to a room,
 * History and the rest, a space's New page. The screen registers them (`PageKeys`) and the shell's
 * palette reads them (`useScreenCommands`), so ⌘K offers the page's actions without the shell knowing
 * which page is open. Module-level, like the toast store: one screen at a time registers, and its rows
 * go when it unmounts.
 */

export const SCREEN_GROUP = "On this page";

let current: PaletteCommand[] = [];
const listeners = new Set<() => void>();

export function setScreenCommands(commands: PaletteCommand[]): () => void {
  current = commands;
  for (const l of listeners) l();
  return () => {
    if (current !== commands) return;
    current = [];
    for (const l of listeners) l();
  };
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const EMPTY: PaletteCommand[] = [];

export function useScreenCommands(): PaletteCommand[] {
  return useSyncExternalStore(subscribe, () => current, () => EMPTY);
}

/**
 * Presses a page action's own control (`data-page-action="share"` on its trigger), so a key and a
 * palette row open exactly what a click opens, with its state and its checks. False when that control
 * is not drawn here (no right to it, or its feature is off).
 */
export function pressPageAction(name: string): boolean {
  const control = document.querySelector<HTMLElement>(`[data-page-action="${name}"]`);
  if (!control || (control as HTMLButtonElement).disabled) return false;
  control.click();
  return true;
}

/** The events PageHead answers to, for the actions it keeps behind its menu (rename, move, duplicate, the link, trash). */
export const PAGE_ACTION_EVENT = "lib:page-action";

export function requestPageAction(name: "rename" | "move" | "trash" | "duplicate" | "copy-link"): void {
  window.dispatchEvent(new CustomEvent(PAGE_ACTION_EVENT, { detail: name }));
}
