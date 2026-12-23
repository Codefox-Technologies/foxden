"use client";

import { attempt } from "@/lib/ui/attempt";
import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type FocusEvent, type KeyboardEvent, type MouseEvent } from "react";
import { isSubmitChord, SubmitChordHint, SUBMIT_CHORD_ARIA } from "@/packages/brand/react/submit-chord";
import type { ChangeOutcome } from "@/components/views/configure/useConfigure";

/**
 * The one inline editing contract, for every name or description edited where it stands. Enter saves a single
 * line, Cmd/Ctrl+Enter a multi-line text, and Escape puts the old text back. Clicking away saves a valid
 * change, and otherwise just closes. A refusal reopens the box with what was typed and says why; an empty
 * required text is refused on Enter.
 */
export type InlineResult = { status: "saved" } | { status: "sent" } | { status: "refused"; error?: string };

export function inlineResult(out: ChangeOutcome): InlineResult {
  if (out.status === "applied") return { status: "saved" };
  if (out.status === "error") return { status: "refused", error: out.error };
  return { status: "sent" };
}

const FLASH_MS = 900;

export function useInlineEdit({ value, version, onSave, required = false, multiline = false, emptyMessage = "A name is needed. Type one, or press Escape." }: {
  value: string;
  /**
   * Changes whenever the page re-reads (its data): the new text shown while a save was out gives way to
   * the server's then, even when the value ends where it began (renamed, then undone before the re-read).
   */
  version?: unknown;
  /** Called with the trimmed new text, only when it differs from `value`. */
  onSave: (next: string) => Promise<InlineResult>;
  required?: boolean;
  multiline?: boolean;
  emptyMessage?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState<string | null>(null);
  // The new text, shown at once until the page re-reads it (or the save is refused or only proposed).
  const [pending, setPending] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);
  // One answer per edit: Enter (or Save), then the blur as the box closes, must not save twice.
  const done = useRef(false);
  const home = useRef<HTMLElement | null>(null);
  const back = useRef<HTMLElement | null>(null);
  const box = useRef<HTMLElement | null>(null);
  const errorId = useId();

  useEffect(() => { setPending(null); }, [value, version]);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(false), FLASH_MS);
    return () => clearTimeout(t);
  }, [flash]);

  /** Opens the box. `returnTo` is where focus goes when it closes (else the display's own element). */
  const start = useCallback((returnTo?: HTMLElement | null) => {
    done.current = false;
    back.current = returnTo ?? null;
    setDraft(pending ?? value);
    setError(null);
    setEditing(true);
  }, [value, pending]);

  const close = (refocus: boolean) => {
    setEditing(false);
    if (refocus) requestAnimationFrame(() => (back.current?.isConnected ? back.current : home.current)?.focus());
  };
  const cancel = () => { done.current = true; setError(null); close(true); };

  async function commit(how: "enter" | "away") {
    if (done.current) return;
    const next = draft.trim();
    if (next === (pending ?? value).trim()) { done.current = true; setError(null); return close(how === "enter"); }
    if (required && !next) {
      if (how === "away") { done.current = true; setError(null); return close(false); }
      return setError(emptyMessage);
    }
    done.current = true;
    setError(null);
    setPending(next);
    close(how === "enter");
    const out: { status?: InlineResult["status"]; error?: string } = await attempt<{ status?: InlineResult["status"]; error?: string }>(onSave(next));
    if (out.status === "saved") { setFlash(true); return; }
    setPending(null);
    if (out.error) {
      // Refused: the box comes back holding what was typed, with the reason under it.
      done.current = false;
      setDraft(next);
      setError(out.error);
      setEditing(true);
    }
  }

  const onKeyDown = (e: KeyboardEvent) => {
    // The grid's and the page's own keys stay out of the box.
    e.stopPropagation();
    if (e.key === "Escape") { e.preventDefault(); cancel(); return; }
    if (e.key === "Enter" && !e.nativeEvent.isComposing && (!multiline || isSubmitChord(e))) { e.preventDefault(); void commit("enter"); }
  };
  const onBlur = (e: FocusEvent) => {
    const to = e.relatedTarget as Node | null;
    if (to && box.current?.contains(to)) return; // into the box's own Save or Cancel
    void commit("away");
  };

  return {
    editing, draft, error, flash,
    shown: pending ?? value,
    start, cancel,
    save: () => void commit("enter"),
    /** The display's element: focus comes back to it. */
    homeRef: (el: HTMLElement | null) => { home.current = el; },
    /** A single line closes on its own blur; a multi-line box on the wrapper's (`wrap`). */
    field: {
      value: draft,
      autoFocus: true,
      onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { setDraft(e.target.value); if (error) setError(null); },
      onKeyDown,
      onFocus: (e: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => { const n = e.currentTarget.value.length; e.currentTarget.setSelectionRange(n, n); },
      ...(multiline ? {} : { onBlur }),
      "aria-invalid": error ? (true as const) : undefined,
      "aria-describedby": error ? errorId : undefined,
    },
    wrap: {
      ref: (el: HTMLElement | null) => { box.current = el; }, onBlur,
      // Escape from the box's own Save or Cancel leaves it too.
      onKeyDown: (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(); } },
    },
    errorId,
  };
}

export type InlineEdit = ReturnType<typeof useInlineEdit>;

export function InlineError({ edit }: { edit: InlineEdit }) {
  if (!edit.error) return null;
  return <span id={edit.errorId} role="alert" className="sx-inline-error">{edit.error}</span>;
}

/** A press keeps focus in the box, so it isn't a click away. */
export function InlineActions({ edit, saveLabel = "Save" }: { edit: InlineEdit; saveLabel?: string }) {
  const hold = (e: MouseEvent) => e.preventDefault();
  return (
    <div className="sx-inline-actions">
      <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onMouseDown={hold} onClick={edit.cancel}>Cancel</button>
      <button type="button" className="fx-btn fx-btn-primary fx-btn-sm" aria-keyshortcuts={SUBMIT_CHORD_ARIA} onMouseDown={hold} onClick={edit.save}>
        {saveLabel}<SubmitChordHint className="fx-kbd" />
      </button>
    </div>
  );
}
