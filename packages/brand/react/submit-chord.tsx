"use client";

import { useCallback, useEffect, useState, type KeyboardEvent, type ReactElement } from "react";
import { useLocale } from "./locale";

/**
 * The send chord — Cmd/Ctrl+Enter — as one piece of behaviour for the whole
 * suite.
 *
 * **Why this exists at all.** Every product has at least one place where you
 * type a paragraph and then send it: a comment, a note, a bug report, a decline
 * reason. In all of them the primary control is a mouse target and nothing
 * else, because the field is a `<textarea>` and Enter belongs to the field. So
 * the thing a person does dozens of times a day is the one thing they have to
 * reach for the mouse to do. The chord is the standard answer, and the reason
 * it is here rather than written out five times is that "which modifiers count"
 * and "how the badge is spelled" are exactly the details that drift when they
 * are copied.
 *
 * **It is headless on purpose.** This module renders no colour, no border and
 * no class of its own: it hands back a keydown handler and a string, and
 * `<SubmitChordHint>` puts that string in a `<kbd>` wearing whatever class the
 * product passes. Five products wear five design languages between them —
 * Corsac's CSS Modules, Pampas' primitives, Arctic's Tailwind, Fennec's own
 * palette, Admin's machine family — and a shared stylesheet reaching into all
 * of them is a bigger promise than a shortcut needs to make. `BugReportDialog`
 * is the one component here that had to solve the palette problem, and it
 * solved it with a `--fxbug-*` variable per colour; a chord badge is one
 * `currentColor` box and does not need that machinery.
 */

/* --------------------------------------------------------------- matching -- */

/**
 * Is this keydown the chord?
 *
 * Both modifiers count on every platform, deliberately. Which one is "correct"
 * is a property of the keyboard rather than of the machine — a Mac with a PC
 * keyboard presses Ctrl and means it, and somebody remoted into a Windows box
 * from a Mac presses whichever their muscle memory reaches for. Accepting both
 * costs nothing: neither Cmd+Enter nor Ctrl+Enter has another job in a form.
 *
 * Alt and Shift are NOT filtered out. Shift+Enter is a deliberate newline in
 * some fields, but Cmd+Shift+Enter is nobody's newline, and a person holding
 * an extra modifier by accident meant to send.
 */
export function isSubmitChord(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey">): boolean {
  return e.key === "Enter" && (e.metaKey || e.ctrlKey);
}

/* ------------------------------------------------------------------ label -- */

/** `⌘↩` on an Apple keyboard, `Ctrl ↩` everywhere else (the Control cap is messages.keys.ctrl). */
const MAC_CHORD = "⌘↩";

/**
 * The chord spelled the way the reader's own keyboard spells it, or `null`
 * until that is known.
 *
 * `null` on the first render, always: the server has no platform to read, and
 * a badge that says `Ctrl` on a Mac for one frame before correcting itself is
 * worse than one that arrives a frame late. Every product here server-renders
 * something, so this is a hydration correctness matter and not only a polish
 * one — a value that differs between the server and the first client render is
 * a hydration mismatch React will complain about and then patch over.
 *
 * The handler accepts both modifiers regardless (see `isSubmitChord`), so this
 * is a label and never a gate: a wrong guess here costs a wrong-looking badge,
 * never a shortcut that does not fire.
 */
export function useSubmitChord(): string | null {
  const ctrl = useLocale().messages.keys.ctrl;
  const [mac, setMac] = useState<boolean | null>(null);
  useEffect(() => {
    setMac(/Mac|iPhone|iPad|iPod/.test(navigator.userAgent));
  }, []);
  return mac === null ? null : mac ? MAC_CHORD : `${ctrl} ↩`;
}

/* ---------------------------------------------------------------- handler -- */

/**
 * What to run when the chord is pressed, or a falsy value to accept the chord
 * and do nothing with it.
 *
 * Falsy is the busy state, and it is a value rather than a second argument
 * because that is how it reads at the call site:
 * `useChordSubmit(!busy && send)`. A disabled Send button already stops the
 * mouse; without this the chord would walk straight past it and fire a second
 * request.
 */
export type ChordSubmit = (() => void) | null | undefined | false;

/**
 * A keydown handler that fires `send` on Cmd/Ctrl+Enter.
 *
 * Bind it to the **form** rather than to the textarea wherever there is a
 * form: somebody who has just picked an option below the field is as finished
 * as somebody still typing in it, and a shortcut that works in one control and
 * not the one next to it is a shortcut people stop trusting.
 *
 * This is the variant for a composer that is a div with a button rather than a
 * real form — bind it to the field and give it the send function. Where there
 * IS a form, reach for `useChordFormSubmit` below, which submits it through
 * `requestSubmit()` so the chord and the button cannot drift apart.
 *
 * Plain Enter is left alone. These are paragraph fields, and a field that
 * sends on Enter is a field that eats half-written sentences.
 */
export function useChordSubmit(send: ChordSubmit): (e: KeyboardEvent) => void {
  return useCallback(
    (e: KeyboardEvent) => {
      if (!isSubmitChord(e) || !send) return;
      // Stopped here rather than left to bubble: an enclosing dialog, drawer or
      // list may well have its own Enter handling, and the chord has already
      // been spent.
      e.preventDefault();
      e.stopPropagation();
      send();
    },
    [send],
  );
}

/**
 * `useChordSubmit` for the case that turns out to be almost all of them: the
 * handler is on a `<form>` and the chord should submit that form.
 *
 * Saves the call site a ref, because the handler is bound to the form and so
 * `currentTarget` already IS the form. `requestSubmit()` rather than
 * `submit()`, for the reason above: it fires the submit event, so the chord
 * and the button run the same handler and the same constraint validation.
 * Where a composer is a div with a button rather than a real form, reach for
 * `useChordSubmit` instead.
 *
 * `enabled` is false while the submit is in flight — a disabled button stops
 * the mouse, and without this the chord would walk past it into a second
 * request.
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

/* ------------------------------------------------------------------- badge -- */

export interface SubmitChordHintProps {
  /**
   * The product's own class for a key cap. Required rather than defaulted:
   * five design systems have five answers and a default would silently be the
   * wrong one in four of them.
   */
  className: string;
}

/**
 * The chord, rendered on the control that fires it — which is the only place
 * anybody looks for a shortcut.
 *
 * `aria-hidden`, always. It is a picture of the shortcut, not a second name
 * for the button: a screen reader announcing "Send Command Return" is reading
 * the label wrong. Put `aria-keyshortcuts="Meta+Enter Control+Enter"` on the
 * button instead, which is the attribute that exists for this.
 *
 * Renders nothing until the platform is known, so the button must not depend
 * on the badge for its size — this sits BESIDE a label, never instead of one.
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
