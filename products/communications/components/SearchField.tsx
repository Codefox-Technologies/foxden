"use client";
import { useMemo, type ReactNode } from "react";
import { MessageSquare, Search, X } from "lucide-react";
import type { ConversationSummary, StaffWorkspace } from "@/lib/client/types";
import { rankFuzzy } from "@/packages/brand/react/fuzzy";
import { Highlight } from "@/packages/brand/react/Highlight";
import { isMac, openPalette } from "@/packages/brand/react/keys";
import { Avatar } from "@/packages/brand/react/Avatar";
import { SearchMenuFoot, useSearchMenu } from "./SearchMenu";
import { statusChip } from "./list-view";

type Suggestion = {
  id: string;
  group: "People" | "Conversations";
  label: string;
  detail: string;
  lead: ReactNode;
  status?: ConversationSummary["status"];
  pick: () => void;
};

type Person = {
  key: string;
  name: string;
  email: string | null;
  teammate: boolean;
  latest: ConversationSummary;
  count: number;
};

// Everyone the loaded conversations mention: visitors by email (or name when
// there is none) and teammates by id, each pointing at their latest conversation.
function peopleIn(items: ConversationSummary[]): Person[] {
  const people = new Map<string, Person>();
  const add = (key: string, name: string, email: string | null, teammate: boolean, item: ConversationSummary) => {
    const found = people.get(key);
    if (!found) return people.set(key, { key, name, email, teammate, latest: item, count: 1 });
    found.count++;
    if (item.updatedAt > found.latest.updatedAt) found.latest = item;
  };
  for (const item of items) {
    add(`visitor:${item.contactEmail ?? item.contactName}`, item.contactName, item.contactEmail, false, item);
    if (item.assigneeId && item.assigneeName)
      add(`staff:${item.assigneeId}`, item.assigneeName, null, true, item);
  }
  return [...people.values()];
}

/**
 * The list's search box. Typing still filters the list through the server
 * search; the dropdown under it fuzzy-matches what is loaded, so a half-typed
 * name ("aidn chr") finds the person and their conversations straight away.
 */
export function SearchField({
  workspace,
  items,
  search,
  setSearch,
  onSelect,
}: {
  workspace: StaffWorkspace;
  items: ConversationSummary[];
  search: string;
  setSearch: (value: string) => void;
  onSelect: (id: string) => void;
}) {
  const query = search.trim();

  const suggestions = useMemo<Suggestion[]>(() => {
    if (!query) return [];
    const inboxName = (id: string) =>
      workspace.inboxes.find((inbox) => inbox.id === id)?.name ?? "Web";
    const people = rankFuzzy(query, peopleIn(items), (p) => [p.name, p.email ?? ""])
      .slice(0, 5)
      .map<Suggestion>((person) => ({
        id: person.key,
        group: "People",
        label: person.name,
        detail: [
          person.teammate ? "Teammate" : person.email,
          `${person.count} conversation${person.count === 1 ? "" : "s"}`,
        ]
          .filter(Boolean)
          .join(" · "),
        lead: <Avatar name={person.name} size="xs" />,
        pick: () => onSelect(person.latest.id),
      }));
    // Names and subjects only: letters scattered across a long preview match
    // almost any query. Literal preview text is the server search's job.
    const conversations = rankFuzzy(query, items, (item) => [
      item.subject,
      item.contactName,
    ])
      .slice(0, 6)
      .map<Suggestion>((item) => ({
        id: item.id,
        group: "Conversations",
        label: item.subject,
        detail: `${item.contactName} · ${inboxName(item.inboxId)}`,
        lead: (
          <span className="search-icon" aria-hidden="true">
            <MessageSquare size={14} />
          </span>
        ),
        status: item.status,
        pick: () => onSelect(item.id),
      }));
    return [...people, ...conversations];
  }, [query, items, workspace.inboxes, onSelect]);

  const { box, listId, index, showing, inputProps, optionProps } = useSearchMenu({
    search,
    setSearch,
    count: suggestions.length,
    visible: suggestions.length > 0,
    onChoose: (at) => suggestions[at]?.pick(),
  });

  return (
    <div className="search-field" ref={box}>
      <Search size={16} aria-hidden="true" />
      <input
        id="conversation-search"
        data-fx-search
        className="fx-input"
        aria-label="Search conversations and people"
        aria-keyshortcuts="/"
        placeholder="Search people, chats"
        {...inputProps}
      />
      {search ? (
        <button
          type="button"
          className="search-clear"
          aria-label="Clear search"
          onClick={() => setSearch("")}
        >
          <X size={14} aria-hidden="true" />
        </button>
      ) : (
        // One search bar: empty, its end is the door to the ⌘K palette. The
        // cap is the suite's `.fx-kbd`; `.search-kbd` only says where it sits.
        <button
          type="button"
          className="fx-kbd search-kbd"
          aria-label="Open command palette"
          aria-keyshortcuts="Meta+K Control+K"
          onClick={() => openPalette()}
        >
          {isMac() ? "⌘K" : "Ctrl K"}
        </button>
      )}
      {showing && (
        <div className="search-menu" id={listId} role="listbox" aria-label="Suggestions">
          {(["People", "Conversations"] as const).map((group) => {
            const members = suggestions
              .map((suggestion, at) => ({ suggestion, at }))
              .filter(({ suggestion }) => suggestion.group === group);
            if (!members.length) return null;
            return (
              <div key={group} role="group" aria-label={group}>
                <p className="search-group" aria-hidden="true">
                  {group}
                </p>
                {members.map(({ suggestion, at }) => (
                  <div
                    key={suggestion.id}
                    {...optionProps(at)}
                    className={`search-option ${at === index ? "is-active" : ""}`}
                  >
                    {suggestion.lead}
                    <span className="search-text">
                      <span className="search-label">
                        <Highlight text={suggestion.label} query={query} />
                      </span>
                      <small>{suggestion.detail}</small>
                    </span>
                    {suggestion.status && (
                      <span className={statusChip(suggestion.status)}>
                        {suggestion.status}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            );
          })}
          <SearchMenuFoot />
        </div>
      )}
    </div>
  );
}
