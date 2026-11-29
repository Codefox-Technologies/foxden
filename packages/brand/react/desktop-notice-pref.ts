import { safeLocal } from "./storage.ts";

/** Where the per-browser choice lives; each product's origin keeps its own. */
const PREF_KEY = "fx-desktop-notices";

/** Whether this browser wants notices from this product: yes unless the person turned the Desktop row off. */
export function desktopNoticesWanted(): boolean {
  return safeLocal.get(PREF_KEY) !== "off";
}

/** Every mounted `useDesktopNoticePref` on this page: the bell's Desktop row and a screen that says what it is set to. */
const prefListeners = new Set<(on: boolean) => void>();

/** Hears each change of this browser's choice made on this page; returns the unsubscribe. */
export function onDesktopNoticesChange(listen: (on: boolean) => void): () => void {
  prefListeners.add(listen);
  return () => { prefListeners.delete(listen); };
}

/** Saves this browser's choice and tells every screen on the page showing it. */
export function setDesktopNoticesWanted(on: boolean): void {
  safeLocal.set(PREF_KEY, on ? "on" : "off");
  for (const listen of [...prefListeners]) listen(on);
}
