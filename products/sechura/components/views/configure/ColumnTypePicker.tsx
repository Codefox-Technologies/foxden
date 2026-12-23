"use client";

import { useId, useMemo, useState, type KeyboardEvent } from "react";
import { ICON } from "@/components/ui/icons";
import { kindLabel } from "@/lib/ui/board-builder";
import { ALL } from "./kinds";

/** The same listbox-behind-a-combobox as the Picker. `only` narrows it to a column's conversion targets. */
export function ColumnTypePicker({ label, only, onPick, onCancel }: { label: string; only?: readonly string[]; onPick: (type: string) => void; onCancel: () => void }) {
  const listId = useId();
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return ALL.filter((k) => (!only || only.includes(k.type)) && (!q || kindLabel(k.type).toLowerCase().includes(q) || k.hint.toLowerCase().includes(q)));
  }, [query, only]);
  const [active, setActive] = useState(0);
  const at = Math.min(active, Math.max(0, shown.length - 1));
  const optId = (i: number) => `${listId}-k${i}`;

  function onKeyDown(e: KeyboardEvent) {
    const move = (d: number) => {
      e.preventDefault();
      if (!shown.length) return;
      const next = Math.min(Math.max(0, at + d), shown.length - 1);
      setActive(next);
      // Focus stays in search, so the browser won't reveal the active option for us.
      document.getElementById(optId(next))?.scrollIntoView?.({ block: "nearest" });
    };
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onCancel(); }
    else if (e.key === "ArrowDown") move(1);
    else if (e.key === "ArrowUp") move(-1);
    else if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); if (shown[at]) onPick(shown[at]!.type); }
  }

  let lastGroup = "";
  return (
    <div className="sx-kinds" onKeyDown={onKeyDown}>
      <input className="sx-picker-search" role="combobox" aria-expanded="true" aria-controls={listId} aria-label={label} aria-autocomplete="list"
        aria-activedescendant={shown.length ? optId(at) : undefined} placeholder="Search column types" autoFocus data-autofocus=""
        value={query} onChange={(e) => { setQuery(e.target.value); setActive(0); const list = document.getElementById(listId); if (list) list.scrollTop = 0; }} />
      <ul id={listId} role="listbox" aria-label={label} className="sx-kinds-list">
        {shown.map((k, i) => {
          const head = !query && k.group !== lastGroup && !only;
          lastGroup = k.group;
          const Icon = k.icon;
          return [
            head ? <li key={`g-${k.group}`} role="presentation" className="sx-kinds-group">{k.group}</li> : null,
            <li key={k.type} id={optId(i)} role="option" aria-selected={i === at} data-active={i === at || undefined} className="sx-kind"
              data-kind={k.type} onMouseMove={() => setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(k.type)}>
              <span className="sx-kind-icon" aria-hidden="true"><Icon {...ICON} /></span>
              <span className="sx-kind-text"><span className="sx-kind-name">{kindLabel(k.type)}</span><span className="sx-kind-hint">{k.hint}</span></span>
            </li>,
          ];
        })}
        {!shown.length && <li className="sx-picker-none" role="presentation">{only ? "This column can't change to anything matching that." : `No column type matches “${query}”`}</li>}
      </ul>
    </div>
  );
}
