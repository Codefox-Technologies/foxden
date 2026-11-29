"use client";
import { useId, useState, type KeyboardEvent, type RefObject } from "react";
import { rankFuzzy } from "@/packages/brand/react/fuzzy";
import { Avatar } from "@/packages/brand/react/Avatar";
import { Highlight } from "@/packages/brand/react/Highlight";

export type MentionCandidate = {
  id: string;
  name: string;
  kind: "teammate" | "contact";
  detail?: string;
};

// The "@word" the caret is sitting at the end of, if any: an @ at the start of
// the text or after whitespace, then no whitespace up to the caret.
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const match = /(^|\s)@([^\s@]*)$/.exec(text.slice(0, caret));
  if (!match) return null;
  return { start: caret - match[2]!.length - 1, query: match[2]! };
}

/**
 * @-mentions for a textarea. Typing "@" opens a list of the people who can be
 * tagged here, fuzzy-matched as you type; ↑/↓ move, Enter or Tab insert
 * "@Name ", Esc closes. The tag is text in the message; in an internal note it
 * also puts the conversation in that teammate's bell (lib/domain/notifications.ts).
 */
export function useMentions({
  field,
  value,
  setValue,
  candidates,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  value: string;
  setValue: (value: string) => void;
  candidates: MentionCandidate[];
}) {
  const listId = useId();
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  // Fixed to the textarea's top edge: the compose area scrolls, and an
  // absolutely placed list inside it would be clipped.
  const [anchor, setAnchor] = useState<{ left: number; bottom: number; width: number }>();
  const at = candidates.length ? mentionAt(value, caret) : null;
  const matches = at
    ? rankFuzzy(at.query, candidates, (c) => [c.name, c.detail ?? ""])
        .slice(0, 6)
        // Teammates, then contacts: the order the groups draw, so ↓ walks down the screen.
        .sort((a, b) => Number(a.kind === "contact") - Number(b.kind === "contact"))
    : [];
  const open = !!at && matches.length > 0 && dismissed !== at.start;
  const index = Math.min(active, Math.max(0, matches.length - 1));

  function track() {
    const el = field.current;
    if (!el) return;
    setCaret(el.selectionStart ?? el.value.length);
    const rect = el.getBoundingClientRect();
    setAnchor({ left: rect.left + 8, bottom: window.innerHeight - rect.top + 6, width: rect.width - 16 });
  }

  function insert(candidate: MentionCandidate) {
    if (!at) return;
    const tag = `@${candidate.name} `;
    const next = value.slice(0, at.start) + tag + value.slice(caret);
    const position = at.start + tag.length;
    setValue(next);
    setCaret(position);
    setActive(0);
    requestAnimationFrame(() => {
      const el = field.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(position, position);
    });
  }

  // Returns true when the key belonged to the open list.
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!open || event.nativeEvent.isComposing) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setActive((index + delta + matches.length) % matches.length);
    } else if ((event.key === "Enter" && !event.metaKey && !event.ctrlKey) || event.key === "Tab") {
      insert(matches[index]!);
    } else if (event.key === "Escape") {
      setDismissed(at!.start);
    } else {
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  const input = {
    "aria-controls": open ? listId : undefined,
    "aria-activedescendant": open ? `${listId}-${index}` : undefined,
    onSelect: track,
    onClick: track,
    onKeyUp: track,
  };

  const groups = (["teammate", "contact"] as const).filter((kind) =>
    matches.some((m) => m.kind === kind),
  );
  const menu = open ? (
    <div
      className="mention-menu"
      id={listId}
      role="listbox"
      aria-label="Tag someone"
      style={anchor && { left: anchor.left, bottom: anchor.bottom, maxWidth: anchor.width }}
    >
      {groups.map((kind) => (
        <div key={kind} role="group" aria-label={kind === "teammate" ? "Teammates" : "Contacts"}>
          <p className="search-group" aria-hidden="true">
            {kind === "teammate" ? "Teammates" : "Contacts"}
          </p>
          {matches.map((candidate, at) =>
            candidate.kind !== kind ? null : (
              <div
                key={candidate.id}
                id={`${listId}-${at}`}
                role="option"
                aria-selected={at === index}
                className={`search-option ${at === index ? "is-active" : ""}`}
                onMouseMove={() => at !== index && setActive(at)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => insert(candidate)}
              >
                <Avatar name={candidate.name} size="xs" />
                <span className="search-text">
                  <span className="search-label">
                    <Highlight text={candidate.name} query={mentionAt(value, caret)?.query ?? ""} />
                  </span>
                  {candidate.detail && <small>{candidate.detail}</small>}
                </span>
              </div>
            ),
          )}
        </div>
      ))}
    </div>
  ) : null;

  return { input, onKeyDown, menu, track };
}
