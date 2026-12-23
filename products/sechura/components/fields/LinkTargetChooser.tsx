"use client";

import { attempt } from "@/lib/ui/attempt";
import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import type { FieldDef, Id } from "@/lib/core/types";
import type { LinkChip } from "@/lib/ui/link-chips";
import { linkTargetsByIdAction, searchLinkTargetsAction } from "@/app/(work)/actions";
import { useDebounced } from "@/packages/brand/react/use-debounced";
import { ICON_SM } from "@/components/ui/icons";
import { ColourDot } from "./ColourDot";

/**
 * Drawn inline, since the filter panel is itself a popover. An id the viewer can't read reads "Unknown
 * record", exactly as a missing id does.
 */
export function LinkTargetChooser({ board, field, value, onChange }: { board: string; field: FieldDef; value: Id | null; onChange: (id: Id | null) => void }) {
  const listId = useId();
  const [chosen, setChosen] = useState<LinkChip | null>(null);
  const [query, setQuery] = useState("");
  const q = useDebounced(query, 200);
  const [found, setFound] = useState<LinkChip[]>([]);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(0);

  useEffect(() => {
    if (!value) return setChosen(null);
    if (chosen?.id === value) return;
    let live = true;
    void attempt(linkTargetsByIdAction({ board, field: field.key, ids: [value] })).then((r) => {
      if (live) setChosen(r.data?.[0] ?? { id: value, displayId: "", title: r.ok ? "Unknown record" : "Record not loaded", colour: null });
    });
    return () => { live = false; };
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return;
    let live = true;
    void attempt(searchLinkTargetsAction({ board, field: field.key, q })).then((r) => { if (live) { setFailed(!r.ok); setFound(r.data ?? []); setActive(0); } });
    return () => { live = false; };
  }, [q, open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (value && chosen) {
    return (
      <span className="sx-rule-value sx-link-choice">
        <span className="sx-link-chip" title={chosen.displayId ? `${chosen.displayId} ${chosen.title}` : undefined}>
          {chosen.colour && <ColourDot colour={chosen.colour} />}<span>{chosen.title}</span>
        </span>
        <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label="Choose another record" onClick={() => { onChange(null); setOpen(true); }}>
          <X {...ICON_SM} aria-hidden />
        </button>
      </span>
    );
  }
  const pick = (c: LinkChip) => { setChosen(c); setOpen(false); setQuery(""); onChange(c.id); };
  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, Math.max(0, found.length - 1))); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); const c = found[active]; if (c) pick(c); }
    else if (e.key === "Escape" && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); }
  }
  return (
    <span className="sx-rule-value sx-link-choose">
      <input className="fx-input fx-input-sm" role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
        aria-label={`${field.name}: a record`} placeholder="Find a record" value={query}
        aria-activedescendant={open && found.length ? `${listId}-o${active}` : undefined}
        onFocus={() => setOpen(true)} onChange={(e) => { setQuery(e.target.value); setOpen(true); }} onKeyDown={onKeyDown}
        onBlur={() => setTimeout(() => setOpen(false), 150)} />
      {open && (
        <ul id={listId} role="listbox" aria-label={`${field.name} records`} className="sx-picker-list sx-link-choose-list">
          {found.map((c, i) => (
            <li key={c.id} id={`${listId}-o${i}`} role="option" aria-selected={false} data-active={i === active || undefined} className="sx-picker-option"
              onMouseEnter={() => setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(c)}>
              {c.colour ? <ColourDot colour={c.colour} /> : <span className="wl-dot" aria-hidden="true" />}
              <span className="sx-picker-label">{c.title}</span>
              <span className="sx-picker-hint">{c.boardName && `${c.boardName} · `}{c.displayId}</span>
            </li>
          ))}
          {!found.length && <li className="sx-picker-none" role="presentation">{failed ? "The search didn't load. Type again to retry." : query.trim() ? "Nothing matches" : "Type to find a record"}</li>}
        </ul>
      )}
    </span>
  );
}
