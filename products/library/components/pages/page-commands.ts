"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import type { PaletteCommand } from "@/packages/brand/react/CommandPalette";

/**
 * The screen registers its rows (`PageKeys`) and the shell's palette reads them. Module-level: one screen
 * at a time registers, and its rows go when it unmounts.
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
 * Presses the action's own control (`data-page-action="share"`), so a key opens exactly what a click
 * opens, with its checks. False when that control is not drawn here.
 */
export function pressPageAction(name: string): boolean {
  const control = document.querySelector<HTMLElement>(`[data-page-action="${name}"]`);
  if (!control || (control as HTMLButtonElement).disabled) return false;
  control.click();
  return true;
}

export const PAGE_ACTION_EVENT = "lib:page-action";

export function requestPageAction(name: "export" | "rename" | "move" | "trash" | "duplicate" | "copy-link"): void {
  window.dispatchEvent(new CustomEvent(PAGE_ACTION_EVENT, { detail: name }));
}

export function usePageAction(name: string, run: () => void, enabled = true) {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    if (!enabled) return;
    const on = (e: Event) => (e as CustomEvent<string>).detail === name && latest.current();
    window.addEventListener(PAGE_ACTION_EVENT, on);
    return () => window.removeEventListener(PAGE_ACTION_EVENT, on);
  }, [name, enabled]);
}
