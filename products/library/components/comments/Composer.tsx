"use client";
/**
 * The picker's Escape closes only the picker. A pick shows as `@Name` and is stored as the person's link
 * (./compose.ts). The text is kept until the write answers, so a refusal loses nothing.
 */
import { createContext, useContext, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import type { Mentioned } from "@/lib/comments/mentions";
import { isRedirect, toastError } from "@/packages/brand/react/toast-store";
import { SUBMIT_CHORD_ARIA, SubmitChordHint, useChordFormSubmit } from "@/packages/brand/react/submit-chord";
import { toBody, toDraft } from "./compose";
import { mentionQuery, MentionPicker, rankPeople, useMentionPeople } from "./MentionPicker";

type Draft = ReturnType<typeof toDraft> & { key: string; busy: boolean; commentId?: string };

/** A page keeps drafts while its rail or drawer is unmounted. Only the composer being typed into redraws. */
function draftStore() {
  const values = new Map<string, Draft>();
  const listeners = new Set<() => void>();
  return {
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    read: (id: string) => values.get(id),
    write(id: string, value: Draft | undefined) {
      if (value) values.set(id, value);
      else values.delete(id);
      listeners.forEach((fn) => fn());
    },
  };
}

const Drafts = createContext<ReturnType<typeof draftStore> | null>(null);

export function CommentDrafts({ children }: { children: ReactNode }) {
  const [store] = useState(draftStore);
  return <Drafts.Provider value={store}>{children}</Drafts.Provider>;
}

export function useCommentDraft(id: string) {
  const shared = useContext(Drafts);
  const [store] = useState(() => shared ?? draftStore());
  const read = () => store.read(id);
  const value = useSyncExternalStore(store.subscribe, read, read);
  return { value, set: (next?: Draft) => store.write(id, next) };
}

export interface ComposerProps {
  pageId: string;
  draft?: ReturnType<typeof useCommentDraft>;
  label: string;
  placeholder?: string;
  submitLabel: string;
  initial?: string;
  autoFocus?: boolean;
  /** Resolves true when the write landed: the field empties. */
  onSubmit: (body: string) => Promise<boolean>;
  onCancel?: () => void;
}

export function Composer({ pageId, draft, label, placeholder, submitLabel, initial, autoFocus, onSubmit, onCancel }: ComposerProps) {
  const local = useCommentDraft("new");
  const { value, set } = draft ?? local;
  const current = value ?? { ...toDraft(initial ?? ""), key: "", busy: false };
  const { text, mentioned, busy } = current;
  const cancel = () => {
    if (busy) return;
    if (!draft) set();
    onCancel?.();
  };
  const [asking, setAsking] = useState<{ query: string; at: number } | null>(null);
  const [active, setActive] = useState(0);
  const field = useRef<HTMLTextAreaElement>(null);
  const caretAfter = useRef<number | null>(null);
  const listId = useId();
  const { people, load } = useMentionPeople(pageId);
  const options = asking ? rankPeople(asking.query, people ?? []) : [];
  const chord = useChordFormSubmit(!busy && !asking);

  const read = (value: string, caret: number) => {
    const q = mentionQuery(value, caret);
    setAsking(q);
    setActive(0);
    if (q) load();
  };

  const pick = (person: Mentioned) => {
    if (!asking || !field.current) return;
    const caret = field.current.selectionStart;
    const inserted = `@${person.name} `;
    const next = text.slice(0, asking.at) + inserted + text.slice(caret);
    set({ ...current, text: next, mentioned: mentioned.some((x) => x.email === person.email) ? mentioned : [...mentioned, person] });
    setAsking(null);
    // Put back as the new text is drawn, before the next key arrives (a frame later, a quick typist's next
    // letters would land after it and be moved).
    caretAfter.current = asking.at + inserted.length;
  };
  useLayoutEffect(() => {
    if (caretAfter.current === null || !field.current) return;
    field.current.setSelectionRange(caretAfter.current, caretAfter.current);
    caretAfter.current = null;
  });

  const keyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!asking) {
      if (e.key === "Escape" && onCancel) {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = Math.max(options.length, 1);
      setActive((i) => (i + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
    } else if ((e.key === "Enter" || e.key === "Tab") && !e.metaKey && !e.ctrlKey && options[active]) {
      e.preventDefault();
      pick(options[active]!);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setAsking(null);
    }
  };

  return (
    <form
      className="lib-composer"
      onKeyDown={chord}
      onSubmit={async (e) => {
        e.preventDefault();
        const body = toBody(text, mentioned);
        if (!body.trim() || busy) return;
        set({ ...current, busy: true });
        // A throw (offline, a 500) keeps the text, as a refusal does, and says so.
        const landed = await onSubmit(body).catch((err: unknown) => {
          if (isRedirect(err)) throw err;
          toastError(initial === undefined ? "Your comment was not sent." : "Your comment was not saved.", err);
          return false;
        });
        set(landed ? undefined : current);
      }}
    >
      <div className="lib-composer-box">
        <textarea
          ref={field}
          className="fx-textarea lib-composer-field"
          aria-label={label}
          placeholder={placeholder}
          value={text}
          rows={text.includes("\n") ? Math.min(8, text.split("\n").length + 1) : 2}
          autoFocus={autoFocus}
          readOnly={busy}
          aria-autocomplete="list"
          aria-controls={asking ? listId : undefined}
          aria-activedescendant={asking && options[active] ? `${listId}-${active}` : undefined}
          onChange={(e) => {
            set({ ...current, text: e.target.value });
            read(e.target.value, e.target.selectionStart);
          }}
          onKeyDown={keyDown}
          onBlur={() => setAsking(null)}
        />
        {asking && <MentionPicker id={listId} options={options} query={asking.query} active={active} loading={people === null} onPick={pick} />}
      </div>
      <div className="lib-composer-actions">
        {onCancel && (
          <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={cancel} disabled={busy}>
            Cancel
          </button>
        )}
        <button type="submit" className="fx-btn fx-btn-primary fx-btn-sm" disabled={busy || !text.trim()} aria-keyshortcuts={SUBMIT_CHORD_ARIA}>
          {submitLabel}
          <SubmitChordHint className="fx-kbd" />
        </button>
      </div>
    </form>
  );
}
