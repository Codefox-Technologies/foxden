/**
 * The suite's keyboard grammar, headless so tests need no DOM: ⌘K palette, `?`
 * sheet, `[` sidebar, `g`+letter jump, `/` search. Bare keys never fire while
 * typing, with a modifier, mid-IME, inside a menu/listbox, or under a modal.
 * Ctrl+K in a Mac text field is left alone: it is the system's kill-to-end-of-line.
 */
import { KEYS_MESSAGES, type KeysMessages } from "./messages/keys.ts";

export type KeyLike = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
  target: unknown;
};

export function isMac(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.userAgent);
}

/** `⌘` on a Mac, `Ctrl` elsewhere — for labels only, never for matching. */
export function modKeyLabel(mac = isMac(), words: Pick<KeysMessages, "ctrl"> = KEYS_MESSAGES): string {
  return mac ? "⌘" : words.ctrl;
}

const NON_TEXT_INPUTS = new Set([
  "button",
  "checkbox",
  "radio",
  "submit",
  "reset",
  "range",
  "color",
  "file",
  "image",
]);

/** A field that takes keys: text inputs, textareas, selects and anything contenteditable. */
export function isTypingTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const element = target as { tagName?: string; type?: string; isContentEditable?: boolean };
  if (element.isContentEditable) return true;
  const tag = element.tagName?.toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") return !NON_TEXT_INPUTS.has((element.type ?? "text").toLowerCase());
  return false;
}

/** Focus inside an open menu, listbox or filter panel owns the keys. */
export function inPopover(target: unknown): boolean {
  const element = target as { closest?: (selector: string) => unknown } | null;
  return !!element?.closest?.('[role="menu"], [role="listbox"], .filter-panel');
}

/** A modal dialog owns focus: global shortcuts stand down so the focus trap holds. */
export function modalOpen(): boolean {
  if (typeof document === "undefined") return false;
  if (document.querySelector('[role="dialog"][aria-modal="true"]')) return true;
  try {
    return !!document.querySelector("dialog:modal");
  } catch {
    return false; // an engine without :modal
  }
}

/** Should a bare (unmodified) key be left alone? */
export function ignoresBareKey(event: KeyLike): boolean {
  return (
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    !!event.isComposing ||
    !!event.defaultPrevented ||
    isTypingTarget(event.target) ||
    inPopover(event.target)
  );
}

/** Is this keydown the bare key `key`, in a place where bare keys count? */
export function isBareKey(event: KeyLike, key: string): boolean {
  return event.key === key && !ignoresBareKey(event);
}

/** ⌘K on a Mac, Ctrl+K elsewhere; both fire while typing, bar Ctrl+K in a Mac field. */
export function isPaletteChord(event: KeyLike, mac = false): boolean {
  if (event.altKey || event.shiftKey || event.key.toLowerCase() !== "k") return false;
  if (event.metaKey) return true;
  return event.ctrlKey && !(mac && isTypingTarget(event.target));
}

export const isSidebarKey = (event: KeyLike) => isBareKey(event, "[");
export const isHelpKey = (event: KeyLike) => isBareKey(event, "?");
export const isSearchKey = (event: KeyLike) => isBareKey(event, "/");
/** `g`, or `G` (caps lock, or a person reading the rail's capital letters). */
export const isGoToLeader = (event: KeyLike) => isBareKey(event, "g") || isBareKey(event, "G");

/** The letter a `g` jump names, when `armed` (the previous key was `g`). Either case. */
export function matchGoTo<T extends string>(
  event: KeyLike,
  armed: boolean,
  table: Readonly<Record<string, T>>,
): T | null {
  if (!armed || ignoresBareKey(event)) return null;
  return table[event.key] ?? table[event.key.toLowerCase()] ?? null;
}

/** A pause this long between two keys starts the listening over: how long
 *  "go to" stays armed after `g`, and the longest gap inside the fox's code
 *  (FoxRun.tsx), so an f now and an o and x minutes later never add up. */
export const KEY_GAP_MS = 2000;

/**
 * "Go to" mode (den canon 4.2, owner): `g` arms it, and while it
 * is armed the rail lights its letters and `SuiteKeys` draws "Go to…". It is
 * the time it was armed, or null at rest.
 */
export type GoMode = { armedAt: number } | null;

/** Still armed at `now`: a letter, Escape or `KEY_GAP_MS` ends it. */
export function isArmed(mode: GoMode, now: number): mode is { armedAt: number } {
  return !!mode && now - mode.armedAt < KEY_GAP_MS;
}

/** Keys that are only ever half of a press: they neither arm nor disarm. */
const HALF_KEYS = new Set(["Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock", "Fn", "OS"]);

export type GoStep<T> = {
  /** The mode after this key. */
  mode: GoMode;
  /** The destination a letter named, or null. */
  to: T | null;
  /** The key was go mode's (a letter it took): the caller swallows it. */
  handled: boolean;
};

/**
 * One keydown through go mode, headless so tests need no DOM. `g` arms it
 * where a bare key counts (never while typing, in a menu or under a modal);
 * armed, a letter in `table` names its destination and disarms, and any other
 * key disarms and goes on to whatever else listens: Escape leaves go mode and
 * still closes what it closes (G11). A held key's repeats and a lone Shift
 * change nothing.
 */
export function goStep<T extends string>(
  mode: GoMode,
  event: KeyLike & { repeat?: boolean },
  table: Readonly<Record<string, T>>,
  { now, modal = false }: { now: number; modal?: boolean },
): GoStep<T> {
  const rest: GoStep<T> = { mode: null, to: null, handled: false };
  if (modal) return rest;
  const armed = isArmed(mode, now);
  if (event.repeat || HALF_KEYS.has(event.key)) return { ...rest, mode: armed ? mode : null };
  const to = matchGoTo(event, armed, table);
  if (to !== null) return { mode: null, to, handled: true };
  if (isGoToLeader(event)) return { mode: { armedAt: now }, to: null, handled: false };
  return rest;
}

/** A `g` jump's two caps, as the rail, its tooltip and Help draw them: "G" and the capital letter. */
export function goCaps(letter: string): [string, string] {
  return ["G", letter.toUpperCase()];
}

/**
 * Letters for `g` jumps from a list of labels: each label takes its first
 * letter still free, then any later letter, so "Settings" and "Signing" become
 * `g s` and `g i`. A label may claim a letter explicitly with `key`, and
 * `key: false` takes none: a row in a capped group of things (canon 4.2),
 * whose rows change as people work, so their letters would too.
 */
export function goToLetters<T extends { label: string; key?: string | false }>(items: readonly T[]): Map<string, T> {
  const taken = new Map<string, T>();
  for (const item of items) if (item.key) taken.set(item.key.toLowerCase(), item);
  for (const item of items) {
    if (item.key || item.key === false) continue;
    const letters = item.label.toLowerCase().replace(/[^a-z]/g, "");
    const free = [...letters].find((c) => c !== "g" && !taken.has(c));
    if (free) taken.set(free, item);
  }
  return taken;
}

/** The id `delta` rows from `current`, clamped; with nothing current, the first (or last) row. */
export function step(ids: readonly string[], current: string | null | undefined, delta: 1 | -1): string | null {
  if (!ids.length) return null;
  const at = current ? ids.indexOf(current) : -1;
  if (at === -1) return delta === 1 ? ids[0]! : ids[ids.length - 1]!;
  return ids[Math.min(ids.length - 1, Math.max(0, at + delta))]!;
}

/* Cross-subtree nudges (palette -> rail, anything -> palette) go through window events, not a provider. */

export const TOGGLE_SIDEBAR_EVENT = "fx:toggle-sidebar";
export const OPEN_PALETTE_EVENT = "fx:open-palette";
/** Said by SuiteKeys when the palette or the shortcut sheet opens: anything floating (Help) steps aside. */
export const PALETTE_OPENED_EVENT = "fx:palette-opened";

/** Which page the palette opens on. */
export type PalettePage = "root" | "shortcuts" | (string & {});

export function toggleSidebar(): void {
  window.dispatchEvent(new Event(TOGGLE_SIDEBAR_EVENT));
}

export function openPalette(page: PalettePage = "root"): void {
  window.dispatchEvent(new CustomEvent<PalettePage>(OPEN_PALETTE_EVENT, { detail: page }));
}

export function onToggleSidebar(listener: () => void): () => void {
  window.addEventListener(TOGGLE_SIDEBAR_EVENT, listener);
  return () => window.removeEventListener(TOGGLE_SIDEBAR_EVENT, listener);
}

export function paletteOpened(): void {
  window.dispatchEvent(new Event(PALETTE_OPENED_EVENT));
}

export function onPaletteOpened(listener: () => void): () => void {
  window.addEventListener(PALETTE_OPENED_EVENT, listener);
  return () => window.removeEventListener(PALETTE_OPENED_EVENT, listener);
}

export function onOpenPalette(listener: (page: PalettePage) => void): () => void {
  const handle = (e: Event) => listener((e as CustomEvent<PalettePage>).detail ?? "root");
  window.addEventListener(OPEN_PALETTE_EVENT, handle);
  return () => window.removeEventListener(OPEN_PALETTE_EVENT, handle);
}
