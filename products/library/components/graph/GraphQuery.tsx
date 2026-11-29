"use client";

import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { FilterMenu, type FilterFacet } from "@/packages/brand/react/Filter";
import { rankFuzzy } from "@/packages/brand/react/fuzzy";
import { Highlight } from "@/packages/brand/react/Highlight";
import { CloseIcon } from "@/components/icons";
import type { GraphModel } from "./model";
import { removeToken, resolveQuery, splitDraft, suggest, type ResolvedToken, type Suggestion } from "./query";

/**
 * The graph's query bar: one field whose finished words are chips, with a combobox
 * that completes keys (`space:`) and their values with how many pages each holds. The query is one string
 * (`value`), the same one the URL carries; the word being typed is the input's text and every earlier word is a
 * chip, so a chip removed or a word completed is only an edit of that string. `data-fx-search` makes the suite's
 * `/` land here. Matches are lit by the caller (`matchCount` of `total`); this draws no map.
 *
 * It is the one way to narrow: free text also offers the pages in view whose
 * title matches, under "Go to page", and picking one flies to it (`onGo`) without adding a token. Filter sits inside
 * the capsule at its right end. The look is graph.css's (`.lib-graph-capsule`), glass over the stage.
 */
const nf = new Intl.NumberFormat("en-GB");
const MAX_PAGES = 5;

type Row = { kind: "page"; node: number } | { kind: "token"; s: Suggestion };

export function GraphQuery({
  model,
  shown,
  value,
  onChange,
  onGo,
  onCommit,
  matchCount,
  total,
  facets,
  filters,
  onFilters,
}: {
  model: GraphModel;
  /** The pages in view: the ones a title can be picked from. */
  shown: Uint8Array;
  value: string;
  onChange: (query: string) => void;
  /** A page picked from the list: fly to it. */
  onGo: (node: number) => void;
  /** Words committed with Enter: the screen flies to the match when they light one page. */
  onCommit?: () => void;
  matchCount: number;
  total: number;
  facets: readonly FilterFacet[];
  filters: Record<string, string>;
  onFilters: (values: Record<string, string>) => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const { committed, draft } = useMemo(() => splitDraft(value), [value]);
  const tokens = useMemo(() => resolveQuery(model, committed).tokens, [model, committed]);
  const { nodes, spaces } = model.payload;
  const candidates = useMemo(() => {
    const out: number[] = [];
    for (let i = 0; i < model.n; i++) if (shown[i]) out.push(i);
    return out;
  }, [model, shown]);
  // Free text only: a `key:value` half typed is a filter, never a title.
  const words = draft.trim();
  const pages = useMemo(
    () => (open && words && !words.includes(":") ? rankFuzzy(words, candidates, (i) => [nodes.title[i]!]).slice(0, MAX_PAGES) : []),
    [open, words, candidates, nodes],
  );
  const options = useMemo<Row[]>(
    () => [...pages.map((node): Row => ({ kind: "page", node })), ...(open ? suggest(model, draft).map((s): Row => ({ kind: "token", s })) : [])],
    [pages, model, draft, open],
  );
  const expanded = open && options.length > 0;

  const set = (next: string) => {
    onChange(next);
    setActive(-1);
    setOpen(true);
  };
  const pick = (row: Row) => {
    if (row.kind === "token") return set(committed + row.s.token + (row.s.isKey ? "" : " "));
    // A page: fly to it and leave the query as it was, the words typed to find it dropped.
    onGo(row.node);
    onChange(committed);
    setActive(-1);
    setOpen(false);
  };
  const remove = (t: ResolvedToken) => {
    onChange(removeToken(value, t));
    input.current?.focus();
  };

  const keyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!options.length) {
        if (e.key === "ArrowDown") setOpen(true);
        return;
      }
      e.preventDefault();
      setOpen(true);
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((a) => (a < 0 ? (step > 0 ? 0 : options.length - 1) : (a + step + options.length) % options.length));
    } else if (e.key === "Enter") {
      e.preventDefault();
      // A highlighted option, else the best completion of a `key:value` half typed, else the word as it stands.
      const chosen = expanded ? (options[active] ?? (draft.includes(":") ? options[0] : undefined)) : undefined;
      if (chosen) pick(chosen);
      else if (draft.trim()) {
        set(committed + draft.trim() + " ");
        onCommit?.();
      }
    } else if (e.key === "Tab" && expanded && active >= 0) {
      e.preventDefault();
      pick(options[active]!);
    } else if (e.key === "Escape" && open) {
      // Closing the list is this field's; with nothing open Esc goes on to peel the page's layers.
      e.stopPropagation();
      setOpen(false);
      setActive(-1);
    } else if (e.key === "Backspace" && !draft) {
      // Backspace past the start takes the last chip back into the field to edit.
      const last = tokens[tokens.length - 1];
      if (last) {
        e.preventDefault();
        onChange(value.slice(0, last.start) + last.raw);
      }
    }
  };

  const firstToken = options.findIndex((o) => o.kind === "token");
  return (
    <div className="lib-graph-query">
      <div className="lib-graph-capsule">
        <div className="lib-graph-capsule-field" onMouseDown={(e) => e.target === e.currentTarget && (e.preventDefault(), input.current?.focus())}>
          {tokens.map((t, k) => (
            <span
              key={`${t.start}:${k}`}
              className={`fx-chip fx-chip-sm ${t.valid ? (t.key ? "fx-chip-accent" : "fx-chip-quiet") : "fx-chip-danger"}`}
              title={t.valid ? undefined : t.reason}
              style={{ gap: 4, paddingInlineEnd: 2 }}
            >
              {t.key ? <span style={{ opacity: 0.7 }}>{t.key}:</span> : null}
              <span>{t.label}</span>
              {!t.valid && t.reason ? <span className="fx-sr-only"> ({t.reason})</span> : null}
              <button
                type="button"
                className="fx-btn fx-btn-ghost"
                aria-label={`Remove ${t.key ? `${t.key}: ` : ""}${t.label}`}
                onClick={() => remove(t)}
                style={{ minHeight: 16, width: 16, padding: 0, borderRadius: "var(--fx-radius-pill)" }}
              >
                <CloseIcon size={10} />
              </button>
            </span>
          ))}
          <input
            ref={input}
            type="text"
            role="combobox"
            aria-label="Query the graph"
            aria-expanded={expanded}
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={expanded && active >= 0 ? `${id}-${active}` : undefined}
            placeholder={tokens.length ? "" : "Find a page"}
            autoComplete="off"
            spellCheck={false}
            data-fx-search
            value={draft}
            onChange={(e) => set(committed + e.target.value)}
            onKeyDown={keyDown}
            onFocus={() => setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 120)}
            className="lib-graph-capsule-input"
          />
        </div>
        <span className="fx-hint lib-graph-capsule-count" role="status" aria-live="polite">
          {value.trim() ? `${nf.format(matchCount)} of ${nf.format(total)}` : `${nf.format(total)} pages`}
        </span>
        {value.trim() ? (
          <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => (onChange(""), input.current?.focus())}>
            Clear
          </button>
        ) : null}
        <FilterMenu size="sm" className="lib-graph-capsule-filter" facets={facets} value={filters} onValueChange={onFilters} />
      </div>
      <ul id={`${id}-list`} role="listbox" aria-label="Suggestions" className="fx-menu lib-graph-suggest" hidden={!expanded}>
        {options.map((row, k) => (
          <li key={row.kind === "page" ? `page:${row.node}` : row.s.token} role="presentation" className="lib-graph-suggest-row">
            {k === 0 && pages.length > 0 ? <span className="lib-graph-suggest-head" aria-hidden="true">Go to page</span> : null}
            {k === firstToken && pages.length > 0 ? <span className="lib-graph-suggest-head" aria-hidden="true">Narrow by</span> : null}
            <div
              id={`${id}-${k}`}
              role="option"
              aria-selected={k === active}
              className="fx-menu-item"
              style={{ justifyContent: "space-between", background: k === active ? "var(--fx-accent-soft)" : undefined }}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(row);
              }}
              onMouseEnter={() => setActive(k)}
            >
              {row.kind === "page" ? (
                <>
                  <span className="lib-graph-suggest-title"><Highlight text={nodes.title[row.node]!} query={words} /></span>
                  <span className="fx-hint">{spaces[nodes.space[row.node]!]!.name}</span>
                </>
              ) : (
                <>
                  <span>
                    {row.s.label}
                    {row.s.hint && row.s.isKey ? <span className="fx-hint"> {row.s.hint}</span> : null}
                  </span>
                  {row.s.count !== undefined ? <span className="fx-hint">{nf.format(row.s.count)}</span> : null}
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
