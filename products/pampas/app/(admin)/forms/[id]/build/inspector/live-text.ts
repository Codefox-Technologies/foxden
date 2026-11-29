"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

/**
 * Inspector text that reaches the definition while the person types.
 *
 * The draft is local (so a save landing mid-word never moves the caret) and is
 * committed a moment after the last keystroke, at once on blur, and on unmount.
 * Each commit is one editor command, so the canvas, outline and autosave follow
 * along. `accept` keeps a draft local while it is not valid yet (a half-typed
 * key or pattern), so an invalid value never reaches the save.
 *
 * Until a draft is committed the toolbar must not say "Saved": `usePendingEdits`
 * is true while any draft is waiting.
 */
const COMMIT_DELAY_MS = 300;

let pending = 0;
const listeners = new Set<() => void>();
function warnBeforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = "";
}
function bump(delta: number) {
  const was = pending;
  pending += delta;
  // a word typed in the last moment has not reached the save yet: ask before leaving
  if (was === 0 && pending > 0) window.addEventListener("beforeunload", warnBeforeUnload);
  if (was > 0 && pending === 0) window.removeEventListener("beforeunload", warnBeforeUnload);
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePendingEdits(): boolean {
  return useSyncExternalStore(subscribe, () => pending > 0, () => false);
}

export function useLiveText(
  value: string,
  commit: (next: string) => void,
  accept: (next: string) => boolean = () => true,
) {
  const [draft, setDraftState] = useState(value);
  const draftRef = useRef(value);
  const committedRef = useRef(value);
  const commitRef = useRef(commit);
  const acceptRef = useRef(accept);
  const timerRef = useRef<number | null>(null);
  commitRef.current = commit;
  acceptRef.current = accept;

  // Undo, redo or another control changed the value: show it.
  useEffect(() => {
    if (value === committedRef.current) return;
    committedRef.current = value;
    draftRef.current = value;
    setDraftState(value);
  }, [value]);

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
      bump(-1);
    }
    const next = draftRef.current;
    if (next === committedRef.current || !acceptRef.current(next)) return;
    committedRef.current = next;
    commitRef.current(next);
  }, []);

  useEffect(() => flush, [flush]);

  const setDraft = useCallback((next: string) => {
    draftRef.current = next;
    setDraftState(next);
    if (timerRef.current === null) bump(1);
    else window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(flush, COMMIT_DELAY_MS);
  }, [flush]);

  return { draft, setDraft, flush };
}
