"use client";
/**
 * The @ picker (design §6.8): the active people who can read a page, ranked as the suite's
 * select ranks its options (`rankFuzzy`, with its highlight), in a listbox a text field drives from the
 * keyboard. It is its own piece so anything that takes an @ can mount it: the comment composer here, and
 * WS2b's mentions in a page's own text. A pick is a person; what the field writes for one is
 * `mentionLink` (lib/comments/mentions.ts), `[@Name](mailto:address)`.
 *
 * The field keeps the focus and points at the active option (`aria-activedescendant`, `aria-controls`);
 * the options are pressed with the mouse without taking it (`onMouseDown`).
 */
import { useCallback, useRef, useState } from "react";
import { mentionPeopleAction } from "@/app/(app)/p/[id]/comments/actions";
import type { Mentionable } from "@/lib/comments/people";
import { Avatar } from "@/packages/brand/react/Avatar";
import { rankFuzzy } from "@/packages/brand/react/fuzzy";
import { Highlight } from "@/packages/brand/react/Highlight";

/** The most people the list shows at once: typing narrows it. */
export const PICKER_ROWS = 8;

/** People ranked for what follows the @. */
export function rankPeople(query: string, people: readonly Mentionable[]): Mentionable[] {
  return (query ? rankFuzzy(query, people, (p) => [p.name, p.email]) : [...people]).slice(0, PICKER_ROWS);
}

/** The people a page's comments may mention, asked for once, the first time someone types @. */
export function useMentionPeople(pageId: string): { people: Mentionable[] | null; load: () => void } {
  const [people, setPeople] = useState<Mentionable[] | null>(null);
  const asked = useRef(false);
  const load = useCallback(() => {
    if (asked.current) return;
    asked.current = true;
    void mentionPeopleAction(pageId).then(
      (r) => setPeople(r.people),
      () => setPeople([]),
    );
  }, [pageId]);
  return { people, load };
}

/** What the @ after the caret asks for: the text typed since it, and where it starts. */
export function mentionQuery(text: string, caret: number): { query: string; at: number } | null {
  const m = /(?:^|\s)@([^\s@[\]()]{0,40})$/.exec(text.slice(0, caret));
  return m ? { query: m[1]!, at: caret - m[1]!.length - 1 } : null;
}

export function MentionPicker({
  id,
  options,
  query,
  active,
  loading,
  onPick,
}: {
  id: string;
  options: readonly Mentionable[];
  query: string;
  active: number;
  loading: boolean;
  onPick: (person: Mentionable) => void;
}) {
  return (
    <ul id={id} role="listbox" aria-label="People to mention" className="lib-mention-list">
      {options.length === 0 && (
        <li role="option" aria-selected={false} aria-disabled className="lib-mention-empty">
          {loading ? "Finding people…" : "Nobody who can read this page matches."}
        </li>
      )}
      {options.map((p, i) => (
        <li
          key={p.id}
          id={`${id}-${i}`}
          role="option"
          aria-selected={i === active}
          className="lib-mention-option"
          onMouseDown={(e) => {
            e.preventDefault();
            onPick(p);
          }}
        >
          <Avatar name={p.name} size="xs" />
          <span className="lib-mention-name">
            <Highlight text={p.name} query={query} />
          </span>
          <span className="lib-mention-email">{p.email}</span>
        </li>
      ))}
    </ul>
  );
}
