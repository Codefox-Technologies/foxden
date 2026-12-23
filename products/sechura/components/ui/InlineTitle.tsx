"use client";

import { attempt } from "@/lib/ui/attempt";
import { useEffect, useId, useRef, useState } from "react";
import { SUBMIT_CHORD_ARIA, SubmitChordHint, useChordSubmit } from "@/packages/brand/react/submit-chord";

/** `onSave`, with a request that never got through said as a refusal, so the box keeps what was typed. */
async function saveSafely(onSave: (next: string) => Promise<string | null | false>, next: string): Promise<string | null | false> {
  const out = await attempt<{ refused?: string | null | false; error?: string }>(onSave(next).then((refused) => ({ refused })));
  return out.error ?? out.refused ?? null;
}

/**
 * An empty name on Enter, or a refusal, is said under the box and what was typed stays. Without `onSave` it is
 * plain text. `Tag` is the heading level the name already had; `span` when the heading is someone else's
 * (PageHeader's title).
 */
export function InlineTitle({ value, label, onSave, Tag = "h1", className = "", named = false }: {
  value: string; label: string;
  /** Saves the trimmed name: resolves null when saved, the reason it wasn't, or false when it went elsewhere (sent for approval: the old name stays). */
  onSave?: (next: string) => Promise<string | null | false>;
  Tag?: "h1" | "h2" | "p" | "span"; className?: string;
  /** The button is named "<label>: <text>", for words that aren't a heading. */
  named?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The new name shows at once, until the page's next read carries it.
  const [shown, setShown] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // Open while the box is: Escape, or a save, shuts it before the box's own blur arrives.
  const open = useRef(false);
  const saving = useRef(false);
  const errorId = useId();
  useEffect(() => { setShown(null); }, [value]);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(false), 900);
    return () => clearTimeout(t);
  }, [flash]);
  const name = shown ?? value;
  if (!onSave) return <Tag className={className} title={name}>{name}</Tag>;

  const close = (refocus: boolean) => {
    open.current = false;
    setEditing(false);
    setError(null);
    if (refocus) requestAnimationFrame(() => button.current?.focus());
  };
  async function commit(how: "enter" | "blur") {
    if (!open.current || saving.current) return;
    const next = draft.trim();
    if (next === name) return close(how === "enter");
    if (!next) {
      if (how === "blur") return close(false);
      return setError("A name can't be empty.");
    }
    saving.current = true;
    setBusy(true);
    const refused = await saveSafely(onSave!, next);
    saving.current = false;
    setBusy(false);
    if (refused) return setError(refused);
    if (refused === null) { setShown(next); setFlash(true); }
    close(how === "enter");
  }

  return (
    <Tag className={`${className} sx-inline-title`} data-flash={flash || undefined}>
      {editing ? (
        <>
          <input className="sx-bh-title-input sx-inline-title-input" aria-label={label} value={draft} autoFocus maxLength={200} readOnly={busy}
            size={Math.max(8, draft.length + 1)} aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
            onFocus={(e) => { const n = e.currentTarget.value.length; e.currentTarget.setSelectionRange(n, n); }}
            onChange={(e) => { setDraft(e.target.value); setError(null); }}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); void commit("enter"); }
              if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setDraft(name); close(true); }
            }}
            onBlur={() => void commit("blur")} />
          {error && <span id={errorId} className="fx-error sx-inline-title-error" role="alert">{error}</span>}
        </>
      ) : (
        <button ref={button} type="button" className="sx-bh-title-btn" title={`Rename ${name}`} aria-label={named ? `${label}: ${name}` : undefined}
          onClick={() => { open.current = true; setDraft(name); setEditing(true); }}>{name}</button>
      )}
    </Tag>
  );
}

/** May be emptied. A refusal is said under the box and what was typed stays. */
export function InlineNote({ value, label, placeholder, onSave, className = "" }: {
  value: string; label: string; placeholder: string;
  onSave?: (next: string) => Promise<string | null | false>;
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const open = useRef(false);
  const saving = useRef(false);
  const errorId = useId();
  useEffect(() => { setShown(null); }, [value]);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(false), 900);
    return () => clearTimeout(t);
  }, [flash]);
  const text = shown ?? value;
  const close = (refocus: boolean) => {
    open.current = false;
    setEditing(false);
    setError(null);
    if (refocus) requestAnimationFrame(() => button.current?.focus());
  };
  async function commit(how: "save" | "blur") {
    if (!open.current || saving.current) return;
    const next = draft.trim();
    if (next === text) return close(how === "save");
    saving.current = true;
    setBusy(true);
    const refused = await saveSafely(onSave!, next);
    saving.current = false;
    setBusy(false);
    if (refused) return setError(refused);
    if (refused === null) { setShown(next); setFlash(true); }
    close(how === "save");
  }
  const cancel = () => { setDraft(text); close(true); };
  const chord = useChordSubmit(editing && !busy ? () => void commit("save") : null);
  if (!onSave) return text ? <p className={className}>{text}</p> : null;

  if (!editing) {
    return (
      <button ref={button} type="button" className={`sx-inline-note-btn ${className}`} data-empty={!text || undefined} data-flash={flash || undefined}
        aria-label={`${label}: edit`} onClick={() => { open.current = true; setDraft(text); setEditing(true); }}>{text || placeholder}</button>
    );
  }
  return (
    // Clicking away (out of the box and its buttons) saves; a press on Save or Cancel is theirs.
    <div className="sx-inline-note" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) void commit("blur"); }}>
      <textarea className="fx-textarea sx-inline-note-input" aria-label={label} autoFocus rows={3} maxLength={2000} value={draft} readOnly={busy}
        placeholder={placeholder} aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
        onFocus={(e) => { const n = e.currentTarget.value.length; e.currentTarget.setSelectionRange(n, n); }}
        onChange={(e) => { setDraft(e.target.value); setError(null); }}
        onKeyDown={(e) => {
          chord(e);
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(); }
        }} />
      {error && <span id={errorId} className="fx-error" role="alert">{error}</span>}
      <div className="sx-inline-note-foot">
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" disabled={busy} onClick={cancel}>Cancel</button>
        <button type="button" className="fx-btn fx-btn-primary fx-btn-sm" disabled={busy} aria-keyshortcuts={SUBMIT_CHORD_ARIA} onClick={() => void commit("save")}>
          Save <SubmitChordHint className="fx-kbd" />
        </button>
      </div>
    </div>
  );
}
