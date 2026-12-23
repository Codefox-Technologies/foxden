"use client";

import { useCallback, useEffect, useState, type KeyboardEvent, type ReactElement } from "react";
import { useLocale } from "./locale";

/**
 * The send chord, Cmd/Ctrl+Enter, for every paragraph field in the suite. Headless on purpose: it renders no
 * colour, border or class of its own, so it fits every product's look.
 */

/**
 * Both modifiers count on every platform: which one is right belongs to the keyboard, not the machine (a PC
 * keyboard on a Mac, a remote session). Alt and Shift are deliberately not filtered out: Cmd+Shift+Enter is
 * nobody's newline.
 */
export function isSubmitChord(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey">): boolean {
  return e.key === "Enter" && (e.metaKey || e.ctrlKey);
}

/** `⌘↩` on an Apple keyboard, `Ctrl ↩` everywhere else (the Control cap is messages.keys.ctrl). */
const MAC_CHORD = "⌘↩";

/**
 * The chord as the reader's own keyboard spells it. `null` on the first render, always: the server has no platform
 * to read, and a different value would be a hydration mismatch. A label, never a gate: the handler accepts both
 * modifiers regardless.
 */
export function useSubmitChord(): string | null {
  const ctrl = useLocale().messages.keys.ctrl;
  const [mac, setMac] = useState<boolean | null>(null);
  useEffect(() => {
    setMac(/Mac|iPhone|iPad|iPod/.test(navigator.userAgent));
  }, []);
  return mac === null ? null : mac ? MAC_CHORD : `${ctrl} ↩`;
}

/**
 * What to run on the chord, or a falsy value to accept it and do nothing: the busy state, `useChordSubmit(!busy &&
 * send)`. A disabled Send button stops the mouse; without this the chord would fire a second request.
 */
export type ChordSubmit = (() => void) | null | undefined | false;

/**
 * A keydown handler that fires `send` on Cmd/Ctrl+Enter, for a composer that is a div with a button. Where there
 * is a real form use `useChordFormSubmit`. Plain Enter is left alone: a paragraph field that sends on Enter eats
 * half-written sentences.
 */
export function useChordSubmit(send: ChordSubmit): (e: KeyboardEvent) => void {
  return useCallback(
    (e: KeyboardEvent) => {
      if (!isSubmitChord(e) || !send) return;
      // Stopped here: an enclosing dialog, drawer or list may have its own Enter handling, and the chord has been spent.
      e.preventDefault();
      e.stopPropagation();
      send();
    },
    [send],
  );
}

/**
 * `useChordSubmit` for a real form: bind it to the `<form>`, so it works from every control in it. It calls
 * `requestSubmit()`, not `submit()`, so the chord and the button run the same handler and the same validation.
 * `enabled` is false while the submit is in flight, or the chord would send a second request.
 */
export function useChordFormSubmit(enabled: boolean): (e: KeyboardEvent<HTMLFormElement>) => void {
  return useCallback(
    (e: KeyboardEvent<HTMLFormElement>) => {
      if (!isSubmitChord(e) || !enabled) return;
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.requestSubmit();
    },
    [enabled],
  );
}

export interface SubmitChordHintProps {
  /**
   * The product's own class for a key cap. Required rather than defaulted:
   * five design systems have five answers and a default would silently be the
   * wrong one in four of them.
   */
  className: string;
}

/**
 * The chord, rendered on the control that fires it, which is the only place
 * anybody looks for a shortcut.
 *
 * `aria-hidden`, always. It is a picture of the shortcut, not a second name
 * for the button: a screen reader announcing "Send Command Return" is reading
 * the label wrong. Put `aria-keyshortcuts="Meta+Enter Control+Enter"` on the
 * button instead, which is the attribute that exists for this.
 *
 * Renders nothing until the platform is known, so the button must not depend
 * on the badge for its size, this sits BESIDE a label, never instead of one.
 */
export function SubmitChordHint({ className }: SubmitChordHintProps): ReactElement | null {
  const chord = useSubmitChord();
  if (!chord) return null;
  return (
    <kbd className={className} aria-hidden>
      {chord}
    </kbd>
  );
}

/** The value for `aria-keyshortcuts` on whatever button the chord fires. */
export const SUBMIT_CHORD_ARIA = "Meta+Enter Control+Enter";
