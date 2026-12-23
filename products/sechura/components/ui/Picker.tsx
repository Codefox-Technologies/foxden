"use client";

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { optionAfterKey } from "@/packages/brand/react/grid-state";
import { SUBMIT_CHORD_ARIA, SubmitChordHint } from "@/packages/brand/react/submit-chord";
import { Check, Pencil, X } from "lucide-react";
import { AgentTag, Face } from "@/components/people/Who";
import { isChipColour } from "@/lib/core/fields/colours";
import { ICON_SM } from "./icons";

/**
 * A combobox over a listbox, so it works the same by pointer, keyboard and screen reader. One-valued pickers
 * commit on the pick; many-valued ones toggle and commit on Done. `layout="grid"` draws the options as colour
 * tiles; it is the same listbox.
 */
export interface PickOption { id: string; label: string; colour?: string | null; person?: boolean; hint?: string;
  agent?: boolean }

type Props = {
  label: string;
  heading?: string;
  options: readonly PickOption[];
  value: readonly string[];
  multiple?: boolean;
  layout?: "list" | "grid";
  /** Offer "Clear" (one-valued only): commits null. */
  clearable?: boolean;
  onCommit: (value: string | string[] | null) => void;
  onCancel: () => void;
  /** The caller adds the label and sets it. One-valued pickers only. */
  onCreate?: (label: string) => void;
  /** The create row's verb ("Add", or "Propose" when the label waits for approval). */
  createVerb?: string;
  onEditLabels?: () => void;
  initialQuery?: string;
};

const colourOf = (c: string | null | undefined) => (c && isChipColour(c) ? c : undefined);

export function Picker({ label, heading, options, value, multiple = false, layout = "list", clearable = false, onCommit, onCancel, onCreate, createVerb = "Add", onEditLabels, initialQuery = "" }: Props) {
  const listId = useId();
  const [query, setQuery] = useState(initialQuery);
  const [picked, setPicked] = useState<string[]>([...value]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
  }, [options, query]);
  const [active, setActive] = useState(() => Math.max(0, options.findIndex((o) => value.includes(o.id))));
  const at = Math.min(active, Math.max(0, shown.length - 1 + (onCreate && !multiple && query.trim() && !options.some((o) => o.label.trim().toLowerCase() === query.trim().toLowerCase()) ? 1 : 0)));
  const settled = useRef(false);
  const cols = layout === "grid" ? 2 : 1;
  const people = options.some((o) => o.person);
  const searchable = options.length > 6 || people || !!onCreate || !!initialQuery;
  const typed = query.trim();
  const canCreate = !!onCreate && !multiple && !!typed && !options.some((o) => o.label.trim().toLowerCase() === typed.toLowerCase());

  const commit = (v: string | string[] | null) => { if (settled.current) return; settled.current = true; onCommit(v); };
  const cancel = () => { if (settled.current) return; settled.current = true; onCancel(); };
  // A many-valued picker closed by a press outside keeps what was picked; Escape and Cancel leave without
  // saving. The same set as before saves nothing.
  const latest = useRef({ picked, value, onCommit });
  latest.current = { picked, value, onCommit };
  useEffect(() => () => {
    if (!multiple || settled.current) return;
    const { picked: p, value: v, onCommit: save } = latest.current;
    if (p.length === v.length && p.every((x, i) => x === v[i])) return;
    settled.current = true;
    save(p);
  }, [multiple]);
  const choose = (o: PickOption | undefined) => {
    if (!o) return;
    if (!multiple) return commit(o.id);
    setPicked((p) => (p.includes(o.id) ? p.filter((x) => x !== o.id) : [...p, o.id]));
  };

  function onKeyDown(e: KeyboardEvent) {
    const next = optionAfterKey(at, e.key, { columns: cols, count: shown.length + Number(canCreate), typing: !!query });
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(); }
    else if (next !== null) { e.preventDefault(); setActive(next); }
    else if (e.key === "Enter") {
      e.preventDefault(); e.stopPropagation();
      if (multiple && (e.metaKey || e.ctrlKey)) commit(picked);
      else if (canCreate && (!shown.length || at === shown.length)) create();
      else choose(shown[at]);
    }
  }

  const optId = (i: number) => `${listId}-o${i}`;
  function create() { if (settled.current || !onCreate) return; settled.current = true; onCreate(typed); }
  const chosen = multiple && people ? picked.flatMap((id) => { const o = options.find((x) => x.id === id); return o ? [o] : []; }) : [];
  return (
    <div className="sx-picker" data-layout={layout} data-people={people || undefined} onKeyDown={onKeyDown}>
      {chosen.length > 0 && (
        <ul className="sx-picker-chosen" aria-label="Chosen">
          {chosen.map((o) => (
            <li key={o.id} className="sx-picker-chip">
              <Face name={o.label} agent={o.agent} size="xs" /><span className="sx-picker-chip-name">{o.label}</span>
              <button type="button" className="sx-picker-chip-x" aria-label={`Remove ${o.label}`} onMouseDown={(e) => e.preventDefault()}
                onClick={() => setPicked((p) => p.filter((x) => x !== o.id))}><X size={12} strokeWidth={2} aria-hidden /></button>
            </li>
          ))}
        </ul>
      )}
      {searchable ? (
        <input className="sx-picker-search" role="combobox" aria-expanded="true" aria-controls={listId} aria-label={label} aria-autocomplete="list"
          aria-activedescendant={shown.length || canCreate ? optId(at) : undefined} placeholder={people ? "Search names" : onCreate && !multiple ? "Search or add a label" : "Search"} autoFocus data-autofocus=""
          value={query} onChange={(e) => { setQuery(e.target.value); setActive(0); }} />
      ) : null}
      {people && !query && <p className="sx-picker-heading" aria-hidden="true">{heading ?? (multiple ? "People" : "Assign to")}</p>}
      <ul id={listId} role="listbox" aria-label={label} aria-multiselectable={multiple || undefined} className="sx-picker-list"
        tabIndex={searchable ? -1 : 0} autoFocus={!searchable} data-autofocus={searchable ? undefined : ""}
        aria-activedescendant={!searchable && shown.length ? optId(at) : undefined}>
        {shown.map((o, i) => {
          const on = multiple ? picked.includes(o.id) : value.includes(o.id);
          return (
            <li key={o.id} id={optId(i)} role="option" aria-selected={on} data-active={i === at || undefined} className="sx-picker-option"
              data-colour={layout === "grid" ? colourOf(o.colour) ?? "grey" : undefined}
              onMouseEnter={() => setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(o)}>
              {o.person ? <Face name={o.label} agent={o.agent} size="xs" /> : layout === "list" && o.colour !== undefined
                ? <span className="wl-dot" data-colour={colourOf(o.colour) ?? "grey"} aria-hidden="true" /> : null}
              <span className="sx-picker-label">{o.label}</span>
              {o.hint ? <span className="sx-picker-hint">{o.hint}</span> : null}
              {o.agent ? <AgentTag /> : null}
              {on && <Check {...ICON_SM} aria-hidden className="sx-picker-check" />}
            </li>
          );
        })}
        {canCreate && (
          <li id={optId(shown.length)} role="option" aria-selected={false} data-active={at === shown.length || !shown.length || undefined} className="sx-picker-option sx-picker-create"
            onMouseEnter={() => setActive(shown.length)} onMouseDown={(e) => e.preventDefault()} onClick={create}>
            <span className="sx-picker-label">{createVerb} “{typed}”</span>
          </li>
        )}
        {!shown.length && !canCreate && <li className="sx-picker-none" role="presentation">{query ? `Nothing matches “${query}”` : "Nothing to choose from yet"}</li>}
      </ul>
      {(multiple || (clearable && value.length > 0) || onEditLabels) && (
        <div className="sx-picker-foot" data-labels={onEditLabels && !multiple ? "" : undefined}>
          {onEditLabels && !multiple && <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs sx-edit-labels" onClick={onEditLabels}><Pencil {...ICON_SM} aria-hidden />Edit labels</button>}
          {clearable && !multiple && value.length > 0 && (
            <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={() => commit(null)}><X {...ICON_SM} aria-hidden />Clear</button>
          )}
          {multiple && <>
            <span className="sx-picker-count">{picked.length ? `${picked.length} chosen` : "None chosen"}</span>
            <span className="wl-spacer" />
            <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={cancel}>Cancel</button>
            <button type="button" className="fx-btn fx-btn-primary fx-btn-xs" aria-keyshortcuts={SUBMIT_CHORD_ARIA} onClick={() => commit(picked)}>Done<SubmitChordHint className="fx-kbd" /></button>
          </>}
        </div>
      )}
    </div>
  );
}
